import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setTransport, type Transport } from '../../api/client';
import { parseBlocks, plainInline, renderBlocks } from '../../lib/legalMarkdown';
import { FORBIDDEN_IN_PUBLIC, cleanLegalText, removeRecordRefs, replaceValidationTags, stripInternalHeader } from '../../lib/legalClean';
import { LEGAL_PUBLISHED_ON, preparedLegalText, type LegalKind, type LegalLang } from '../../lib/legalText';
import { setLocale } from '../../lib/i18n';
import { expectNoSeriousViolations } from '../../test/a11y';
import { renderApp } from '../../test/utils';
import { Conditions, Confidentialite } from './Legal';
import Partners from './Partners';
import { SiteFooter } from './SiteChrome';

afterEach(() => {
  setTransport(null);
  setLocale('fr');
});

const ALL: [LegalKind, LegalLang][] = [
  ['cgu', 'fr'],
  ['cgu', 'en'],
  ['confidentialite', 'fr'],
  ['confidentialite', 'en'],
];

const SRC = (kind: LegalKind, lang: LegalLang) => readFileSync(resolve(process.cwd(), '..', '..', 'docs/legal', `${kind}.${lang}.md`), 'utf8');

describe('textes embarqués (docs/legal), nettoyés AU BUILD', () => {
  it.each(ALL)('%s %s : les fichiers sources gardent leurs balises, le texte embarqué n’en contient plus aucune trace', (kind, lang) => {
    expect(SRC(kind, lang)).toMatch(/A VALIDER/);
    const embedded = preparedLegalText(kind, lang);
    for (const re of FORBIDDEN_IN_PUBLIC) expect(embedded, String(re)).not.toMatch(re);
    expect(embedded).toContain(lang === 'fr' ? '(à préciser)' : '(to be specified)');
    expect(embedded.split('\n')[0]).toMatch(/^# /);
    // le nettoyage du plugin est celui des fonctions pures : même résultat
    expect(embedded).toBe(cleanLegalText(SRC(kind, lang), lang));
  });

  it('le texte public (titres ET corps) n’a plus aucun renvoi « (T-xx) » ni « (T-xx, proposé) »', () => {
    for (const [kind, lang] of ALL) expect(preparedLegalText(kind, lang), `${kind}.${lang}`).not.toMatch(/\(\s*T-\d+/);
    expect(removeRecordRefs('### 3.2 Inscription (T-14, proposé)\n### 3.11 Sécurité (T-08, T-09)\ntexte (T-01)')).toBe('### 3.2 Inscription\n### 3.11 Sécurité\ntexte');
    expect(removeRecordRefs('### 3.2 Sign-up (T-14, proposed)')).toBe('### 3.2 Sign-up');
  });

  it('balise sur plusieurs lignes et balises voisines : chacune devient un texte neutre', () => {
    const md = 'a [A VALIDER : un texte\nsur deux lignes] b [A VALIDER : autre] c';
    expect(replaceValidationTags(md, 'fr')).toBe('a (à préciser) b (à préciser) c');
    expect(replaceValidationTags(md, 'en')).toBe('a (to be specified) b (to be specified) c');
  });

  it('une balise [A VALIDER jamais fermée fait échouer le nettoyage (donc le build)', () => {
    expect(() => replaceValidationTags('ok [A VALIDER : jamais fermee', 'fr')).toThrow(/non fermee/);
    expect(() => cleanLegalText('# T\n\n---\n\ntexte [A VALIDER : x', 'fr')).toThrow(/non fermee/);
  });

  it('stripInternalHeader : garde le titre et ce qui suit le premier filet ; sans filet, échec explicite', () => {
    expect(stripInternalHeader('# Titre\n\n**PROJET**\nVersion proposée : x\n\n---\n\n## 1. Suite\ntexte')).toBe('# Titre\n\n\n## 1. Suite\ntexte');
    expect(() => stripInternalHeader('# Titre\n\ntexte sans filet')).toThrow(/En-tete interne introuvable/);
  });

  it('un motif interne restant après nettoyage fait échouer le build', () => {
    expect(() => cleanLegalText('# T\n\n---\n\nvoir Q-SEC02-06 dans le texte', 'fr')).toThrow(/interdit/);
  });

  it('plainInline : sommaire sans marqueurs Markdown', () => {
    expect(plainInline('**Gras** et `code` et *ital*')).toBe('Gras et code et ital');
  });
});

describe('contrôle du JavaScript public (scripts/check-public-bundle.mjs)', () => {
  const script = resolve(process.cwd(), 'scripts/check-public-bundle.mjs');
  const run = (dir: string) => spawnSync(process.execPath, [script, dir], { encoding: 'utf8' });
  // Un fichier qui porte un texte juridique est reconnu à ses titres (empreinte), pas à son nom.
  const LEGAL = 'Conditions générales d\'utilisation de RecallFarm : texte public';

  /** Faux dist : `legal.js` porte l'empreinte (propre), les autres fichiers sont posés par chaque test. */
  function fakeDist(fn: (put: (name: string, text: string) => void, dir: string) => void) {
    const dir = mkdtempSync(join(tmpdir(), 'rf-bundle-'));
    try {
      mkdirSync(join(dir, 'assets'));
      const put = (name: string, text: string) => writeFileSync(join(dir, 'assets', name), `export default ${JSON.stringify(text)}`);
      put('texte-public.js', LEGAL);
      fn(put, dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('échoue si un fichier public contient un motif interne, réussit sinon', () => {
    fakeDist((put, dir) => {
      put('ok.js', 'export default "texte public (à préciser)"');
      expect(run(dir).status).toBe(0);
      for (const bad of ['[A VALIDER : x]', 'PROJET — à faire relire', "Ne pas publier en l'etat", 'Q-SEC02-06', 'SEC-01-R7', 'DRAFT — to be reviewed by a lawyer', 'Inscription (T-14, proposé)']) {
        put('bad.js', bad);
        const r = run(dir);
        expect(r.status, bad).toBe(1);
        expect(r.stderr).toContain('bad.js');
      }
    });
  });

  it('DRAFT : la clé PAY-AGG-DRAFT-OPEN d’un chunk console passe ; le mot isolé dans un fichier portant l’empreinte juridique échoue, quel que soit son nom', () => {
    fakeDist((put, dir) => {
      put('AdminApp-abc.js', 'agg.rule.PAY-AGG-DRAFT-OPEN : A draft is already open ; DRAFT_STATE ; a DRAFT badge');
      expect(run(dir).status).toBe(0);
      // un chunk nommé « Legal-… » SANS empreinte n'est pas un texte juridique : le nom ne compte pas
      put('Legal-abc.js', 'chunk sans texte juridique avec DRAFT');
      expect(run(dir).status).toBe(0);
      // le même mot dans un fichier qui porte l'empreinte échoue, même sous un nom de chunk quelconque
      put('chunk-quelconque.js', `${LEGAL} Terms DRAFT of use`);
      const r = run(dir);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('chunk-quelconque.js');
      put('chunk-quelconque.js', `${LEGAL} PAY-AGG-DRAFT-OPEN et DRAFT_X restent permis`);
      put('Legal-abc.js', 'x');
      expect(run(dir).status).toBe(0);
    });
  });

  it('l’en-tête anglais « DRAFT — to be reviewed » échoue partout, avec les trois variantes de tiret', () => {
    fakeDist((put, dir) => {
      for (const header of ['DRAFT — to be reviewed by a lawyer', 'DRAFT - to be reviewed', 'DRAFT – to be reviewed']) {
        put('AdminApp-abc.js', header);
        expect(run(dir).status, header).toBe(1);
      }
    });
  });

  it('aucun fichier ne porte l’empreinte juridique : le contrôle échoue (il serait inopérant)', () => {
    fakeDist((put, dir) => {
      put('texte-public.js', 'plus aucun titre reconnaissable');
      const r = run(dir);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('empreinte');
    });
  });

  it('le dist/ construit, quand il existe, ne contient aucun motif interne', () => {
    const dist = resolve(process.cwd(), 'dist');
    if (!existsSync(dist)) return;
    expect(run(dist).status).toBe(0);
  });
});

describe('rendu Markdown minimal', () => {
  const html = (md: string) => {
    const { container } = render(<div>{renderBlocks(parseBlocks(md).blocks)}</div>);
    return container;
  };

  it('titres, paragraphes sur plusieurs lignes, listes (avec sous-liste et suite), gras, italique, code, tableau', () => {
    const c = html('# T\n\n## 1. Un\n\nligne une\nligne deux **gras** et *ital* et `code`.\n\n- a\n  suite de a\n  - sous a\n- b\n\n1. x\n2. y\n\n### Sous-titre\n\n| H1 | H2 |\n|---|---|\n| c1 | **c2** |\n');
    expect(c.querySelector('h1')).toBeNull();
    expect(c.querySelector('h2')).toHaveTextContent('1. Un');
    expect(c.querySelector('h3')).toHaveTextContent('Sous-titre');
    expect(c.querySelector('p')).toHaveTextContent('ligne une ligne deux gras et ital et code.');
    expect(c.querySelector('strong')?.textContent).toBe('gras');
    expect(c.querySelector('em')?.textContent).toBe('ital');
    expect(c.querySelector('p code')?.textContent).toBe('code');
    const ul = c.querySelector('ul')!;
    expect(ul.children).toHaveLength(2);
    expect(ul.firstElementChild).toHaveTextContent('a suite de a');
    expect(ul.querySelector('ul li')).toHaveTextContent('sous a');
    expect(c.querySelector('ol')!.children).toHaveLength(2);
    expect(c.querySelectorAll('th')).toHaveLength(2);
    expect(c.querySelector('td strong')?.textContent).toBe('c2');
  });

  it('aucun HTML du Markdown n’est injecté : balises, scripts et liens restent du texte', () => {
    const c = html('## T\n\n<script>alert(1)</script> <img src=x onerror=alert(1)> [lien](javascript:alert(1))\n\n- <b>x</b>');
    expect(c.querySelector('script')).toBeNull();
    expect(c.querySelector('img')).toBeNull();
    expect(c.querySelector('a')).toBeNull();
    expect(c.querySelector('b')).toBeNull();
    expect(c.textContent).toContain('<script>alert(1)</script>');
    expect(c.textContent).toContain('[lien](javascript:alert(1))');
  });
});

describe('/conditions et /confidentialite', () => {
  it.each([
    ['Conditions', Conditions, /Conditions générales d’utilisation|Conditions générales d'utilisation/],
    ['Confidentialité', Confidentialite, /Politique de confidentialité/],
  ] as const)('%s : titre, bandeau provisoire, date de mise en ligne, sommaire, aucune case à cocher', (_n, Page, title) => {
    renderApp(<Page />, '/x');
    expect(screen.getByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    const note = screen.getByRole('note');
    expect(note).toHaveTextContent('Version provisoire, en cours de relecture juridique');
    expect(note).toHaveTextContent(/Mise en ligne le \d{1,2}(er)? décembre 2026/);
    expect(LEGAL_PUBLISHED_ON).toBe('2026-12-08');
    const toc = screen.getByRole('navigation', { name: 'Sommaire' });
    const links = within(toc).getAllByRole('link');
    expect(links.length).toBeGreaterThan(5);
    for (const l of links) expect(l.textContent).not.toMatch(/\*|`/);
    for (const h of screen.queryAllByRole('heading', { level: 3 })) expect(h.textContent).not.toMatch(/\(T-\d/);
    for (const l of links) expect(document.getElementById(l.getAttribute('href')!.slice(1)), l.textContent ?? '').not.toBeNull();
    // aucun consentement lié à ces pages
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/A VALIDER|PROJET —/);
    expect(document.body.textContent).toContain('(à préciser)');
  });

  it('bascule fr/en : titre, bandeau, balises et langue du texte', async () => {
    const user = userEvent.setup();
    renderApp(<Conditions />, '/conditions');
    await user.click(screen.getByRole('button', { name: 'English' }));
    expect(screen.getByRole('heading', { level: 1, name: 'RecallFarm Terms of Use' })).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('Provisional version, under legal review');
    expect(document.body.textContent).toContain('(to be specified)');
    expect(screen.getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed', 'true');
    expect(document.querySelector('article')).toHaveAttribute('lang', 'en');
  });

  it('la langue du site (anglais) ouvre le texte en anglais', () => {
    setLocale('en');
    renderApp(<Confidentialite />, '/confidentialite');
    expect(screen.getByRole('heading', { level: 1, name: 'RecallFarm Privacy Policy' })).toBeInTheDocument();
  });

  it('accessibilité : aucune violation sérieuse', async () => {
    const { container } = renderApp(<Confidentialite />, '/confidentialite');
    await expectNoSeriousViolations(container);
  });
});

describe('pied de page', () => {
  it('« Charte des données » → /confidentialite, « Conditions d’utilisation » → /conditions, « Devenir partenaire » → /partenaires, plus de « Fiches et audios »', () => {
    render(
      <MemoryRouter>
        <SiteFooter />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'Charte des données' })).toHaveAttribute('href', '/confidentialite');
    expect(screen.getByRole('link', { name: 'Conditions d\'utilisation' })).toHaveAttribute('href', '/conditions');
    expect(screen.getByRole('link', { name: 'Devenir partenaire' })).toHaveAttribute('href', '/partenaires');
    expect(screen.queryByText('Fiches et audios')).toBeNull();
  });
});

describe('pied de page en anglais', () => {
  it('les trois libellés viennent des clés i18n', () => {
    setLocale('en');
    try {
      render(
        <MemoryRouter>
          <SiteFooter />
        </MemoryRouter>,
      );
      expect(screen.getByRole('link', { name: 'Data charter' })).toHaveAttribute('href', '/confidentialite');
      expect(screen.getByRole('link', { name: 'Terms of use' })).toHaveAttribute('href', '/conditions');
      expect(screen.getByRole('link', { name: 'Become a partner' })).toHaveAttribute('href', '/partenaires');
    } finally {
      setLocale('fr');
    }
  });
});

describe('/partenaires', () => {
  it('texte, cinq familles de partenaires, formulaire de contact avec le motif site_partenaires', async () => {
    const posts: unknown[] = [];
    const t: Transport = async (m, u, i) => {
      if (m === 'POST' && u.endsWith('/leads')) {
        posts.push(JSON.parse(String(i.body)));
        return new Response('{}', { status: 201 });
      }
      return new Response('{}', { status: 200 });
    };
    setTransport(t);
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <Partners />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Devenir partenaire' })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(5);
    expect(screen.getByRole('heading', { name: 'Ce que RecallFarm apporte' })).toBeInTheDocument();
    expect(container.textContent).toMatch(/moins de cinq exploitations/);
    expect(container.textContent).toContain('Des rappels de vaccins et de soins par l’application, et par e-mail ou SMS selon le pays.');
    expect(container.textContent).not.toMatch(/\d+\s?(FCFA|XAF|€|%)/);
    await user.type(screen.getByLabelText('Numéro de téléphone'), '+237 6 99 12 34 56');
    await user.click(screen.getByRole('button', { name: 'Être rappelé' }));
    expect(await screen.findByText(/C'est noté/)).toBeInTheDocument();
    expect(screen.getByText(/dans les meilleurs délais/)).toBeInTheDocument();
    expect(posts).toEqual([{ phone: '+237699123456', source: 'site_partenaires' }]);
    await expectNoSeriousViolations(container);
  });

  it('anglais par clés', () => {
    setLocale('en');
    const qc = new QueryClient();
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <Partners />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Become a partner' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'What RecallFarm brings' })).toBeInTheDocument();
    expect(screen.getByText('Vaccine and care reminders in the app, and by e-mail or SMS depending on the country.')).toBeInTheDocument();
  });
});
