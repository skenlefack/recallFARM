import { afterEach, describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setTransport, type Transport } from '../../api/client';
import { parseBlocks, renderBlocks } from '../../lib/legalMarkdown';
import { LEGAL_PUBLISHED_ON, LEGAL_SOURCES, preparedLegalText, replaceValidationTags, stripInternalHeader, type LegalKind, type LegalLang } from '../../lib/legalText';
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

describe('textes embarqués (docs/legal)', () => {
  it.each(ALL)('%s %s : en-tête interne retiré, aucune balise [A VALIDER] ni « PROJET » à l’affichage', (kind, lang) => {
    expect(LEGAL_SOURCES[kind][lang]).toMatch(/A VALIDER/); // la source garde ses balises
    const out = preparedLegalText(kind, lang);
    expect(out).not.toMatch(/A VALIDER|\[A VALIDER/);
    expect(out).not.toMatch(/PROJET|DRAFT|Version proposée|Proposed version/);
    expect(out).toContain(lang === 'fr' ? '(à préciser)' : '(to be specified)');
    expect(out.split('\n')[0]).toMatch(/^# /);
  });

  it('balise sur plusieurs lignes et balises voisines : chacune devient un texte neutre', () => {
    const md = 'a [A VALIDER : un texte\nsur deux lignes] b [A VALIDER : autre] c';
    expect(replaceValidationTags(md, 'fr')).toBe('a (à préciser) b (à préciser) c');
    expect(replaceValidationTags(md, 'en')).toBe('a (to be specified) b (to be specified) c');
  });

  it('stripInternalHeader : garde le titre et ce qui suit le premier filet', () => {
    expect(stripInternalHeader('# Titre\n\n**PROJET**\nVersion proposée : x\n\n---\n\n## 1. Suite\ntexte')).toBe('# Titre\n\n\n## 1. Suite\ntexte');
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
    expect(container.textContent).not.toMatch(/\d+\s?(FCFA|XAF|€|%)/);
    await user.type(screen.getByLabelText('Numéro de téléphone'), '6 99 12 34 56');
    await user.click(screen.getByRole('button', { name: 'Être rappelé' }));
    expect(await screen.findByText(/C'est noté/)).toBeInTheDocument();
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
  });
});
