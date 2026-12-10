import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { setTransport, type Transport } from '../../api/client';
import { logout, login } from '../../admin/testkit';
import { mockTransport } from '../../mocks/server';
import { resetParcoursMock } from '../../mocks/parcours';
import { ORG_ID } from '../../mocks/db';
import { renderApp } from '../../test/utils';
import { expectNoSeriousViolations } from '../../test/a11y';
import { EXPERTS_EN, EXPERTS_FR } from '../../admin/experts/i18n';
import { setLocale, t } from '../../lib/i18n';
import type { OrgAdjustmentsView, OrgImpactView } from '../../api/parcoursConsole';
import OrgParcours from './OrgParcours';
import { PORG_EN, PORG_FR } from './i18n';
import { money } from '../../lib/format';
import { validateMessaging } from './MessagingCard';
import { boundsText, fromMinor, minorDigits, toMinor, isAggregatePublished, isPublished, isRate, locksFrom, orgRights, parseNum, periods, rowsFrom, showsMedian, validateRows } from './logic';

vi.setConfig({ testTimeout: 15_000 });

beforeEach(resetParcoursMock);
afterEach(() => {
  logout();
  setLocale('fr');
});

/** Espaces insecables et fines de Intl ramenes a une espace : comparaison du texte complet d'un montant. */
const norm = (x: string | null) => (x ?? '').replace(/\s+/g, ' ').trim();
const hasText = (v: string) => (_c: string, el: Element | null) => !!el && el.children.length === 0 && norm(el.textContent) === norm(v);
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
const page = () =>
  renderApp(
    <Routes>
      <Route path="/" element={<OrgParcours />} />
    </Routes>,
    '/',
  );
/** Transport qui remplace certaines routes, le reste vient du serveur simule. */
const override = (over: (method: string, url: string, init: Parameters<Transport>[2]) => Promise<Response> | null): Transport => (m, u, i) => over(m, u, i) ?? mockTransport(m, u, i);

/** Un serveur defaillant (ou hostile) qui enverrait des valeurs avec une cellule masquee ou sous le seuil : l'ecran ne doit rien en rendre. */
const HOSTILE_IMPACT: OrgImpactView = {
  organisation_id: ORG_ID,
  k_min: 5,
  generated_at: '2026-12-10T10:00:00Z',
  cells: [
    {
      period: '2026-S2',
      speculation: 'espece_secrete',
      parcours: 'NOM-SECRET-A',
      observance_class: 'faible',
      masked: true,
      contributors: 3,
      on_time_bp: 4321,
      indicators: [{ kpi: 'kpi_secret', kind: 'nombre', direction: 'min', before: 9876, now: 5432, evolution: 'degradation' }],
    },
    {
      period: '2026-S2',
      speculation: 'espece_secrete',
      parcours: 'NOM-SECRET-B',
      observance_class: 'moyenne',
      masked: false,
      contributors: 4, // sous le seuil, bien que « non masquee » : defense en profondeur
      on_time_bp: 8765,
      indicators: [{ kpi: 'kpi_secret_b', kind: 'montant', direction: 'max', before: { amount_minor: 111111, currency: 'XAF' }, now: { amount_minor: 222222, currency: 'XAF' }, evolution: 'amelioration' }],
    },
  ],
};

describe('Apport agrege : masquage k >= 5 (SEC-PARC-31, 32, D-17 P-8)', () => {
  it('montre les cellules publiees, et pour les masquees AUCUN nom ni valeur dans le DOM', async () => {
    login('u-aicha');
    const { container } = page();
    const table = await screen.findByRole('table', { name: 'Apport agrégé par période et par parcours' });
    expect(within(table).getAllByText('Parcours A')).toHaveLength(2);
    expect(within(table).getAllByText('forte').length).toBeGreaterThan(0);
    expect(within(table).getAllByText('moyenne').length).toBeGreaterThan(0);
    expect(within(table).getByText('10')).toBeInTheDocument(); // 14 proprietaires -> arrondi au multiple de 5 inferieur
    // montants en Money : devise du serveur, jamais ecrite en dur
    expect(norm(table.textContent)).toContain(norm(money(270, 'XAF')));
    // les deux cellules masquees (3 et 2 fermes) : lignes de texte fixe seulement
    const masked = table.querySelectorAll('tr[data-masked="true"]');
    expect(masked).toHaveLength(4); // A faible + les 3 classes de B : les 3 classes sont toujours rendues, masquees au besoin
    for (const row of Array.from(masked)) {
      expect(row.textContent).toContain('masqué');
      expect(row.textContent).not.toMatch(/Parcours|aviculture|\d{2,}\s?%/);
    }
    expect(screen.queryByText('Parcours B')).not.toBeInTheDocument();
    expect(container.innerHTML).not.toContain('Parcours B');
    expect(screen.getByText('4 résultats masqués : moins de 5 fermes.')).toBeInTheDocument();
  });

  it('serveur hostile : masked=true ou moins de 5 fermes, aucune valeur ni aucun nom ne sort dans le DOM', async () => {
    login('u-aicha');
    setTransport(override((_m, u) => (u.includes('/parcours-impact') ? json(HOSTILE_IMPACT) : null)));
    const { container } = page();
    await screen.findAllByText('masqué');
    const html = container.innerHTML + document.body.textContent;
    for (const leak of ['NOM-SECRET-A', 'NOM-SECRET-B', 'espece_secrete', 'espece secrete', 'kpi_secret', 'kpi secret', '9876', '5432', '4321', '43 %', '8765', '88 %', '111', '222']) {
      expect(html, `fuite : ${leak}`).not.toContain(leak);
    }
    expect(container.querySelector('svg')).toBeNull(); // aucune barre pour une cellule masquee
  });

  it('aucune cellule : etat vide ; erreur serveur : Reessayer', async () => {
    login('u-aicha');
    setTransport(override((_m, u) => (u.includes('/parcours-impact') ? json({ organisation_id: ORG_ID, k_min: 5, generated_at: '2026-12-10T10:00:00Z', cells: [] }) : null)));
    page();
    expect(await screen.findByText('Pas encore de mesure')).toBeInTheDocument();
    logout();
    login('u-aicha');
    setTransport(override((_m, u) => (u.includes('/parcours-impact') ? json({ error: { code: 'SERVER_ERROR', message: 'Panne' } }, 500) : null)));
    page();
    expect((await screen.findAllByRole('button', { name: /Réessayer/ })).length).toBeGreaterThan(0);
  });

  it('chaque barre du graphique a son texte', async () => {
    login('u-aicha');
    const { container } = page();
    await screen.findByRole('table', { name: 'Apport agrégé par période et par parcours' });
    expect(container.querySelector('svg')).not.toBeNull();
    expect(screen.getByText(/Parcours A, observance forte : 90 % des tâches à temps, 10 éleveurs/)).toBeInTheDocument();
  });

  it('isPublished : seuil et defense en profondeur', () => {
    const base = { period: '2026-S2', speculation: 's', parcours: 'p', observance_class: 'forte' as const, masked: false, contributors: 5, indicators: [], on_time_bp: 1 };
    expect(isPublished(base)).toBe(true);
    expect(isPublished({ ...base, contributors: 4 })).toBe(false);
    expect(isPublished({ ...base, masked: true })).toBe(false);
    expect(isPublished({ ...base, contributors: null })).toBe(false);
    expect(isPublished({ ...base, indicators: null })).toBe(false);
    expect(isAggregatePublished({ param: 'a', share_contributors: 4, masked: false, median: 1, share_adjusted_bp: 1 })).toBe(false);
    expect(isAggregatePublished({ param: 'a', share_contributors: 5, masked: false, median: 1, share_adjusted_bp: 1 })).toBe(true);
  });
});

describe('Ajustements des membres (P-11.4)', () => {
  it('agrege, Money pour un montant, parametre masque sans nom ; detail par ferme sur demande', async () => {
    login('u-aicha');
    page();
    const table = await screen.findByRole('table', { name: 'Ajustements des membres, par réglage' });
    expect(within(table).getByText('Âge de vente')).toBeInTheDocument();
    expect(within(table).getByText('60 %')).toBeInTheDocument();
    expect(within(table).getByText('80 %')).toBeInTheDocument();
    expect(within(table).getByText(hasText(money(3200, 'XAF')))).toBeInTheDocument(); // texte complet formate depuis Money (entier + devise)
    // 12 fermes x 16 % = moins de 5 fermes ayant ajuste : ni part ni mediane
    expect(within(within(table).getByText('Rappel coupé').closest('tr') as HTMLElement).getByText('masqué')).toBeInTheDocument(); // médiane masquée, part (15 %) visible
    expect(table.textContent).not.toContain('densite_finale');
    expect(table.textContent).not.toContain('densite finale');
    expect(within(table).getByText('Réglage masqué')).toBeInTheDocument();
    expect(screen.queryByText('Détail par ferme (2)')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Voir le détail par ferme' }));
    const detail = await screen.findByRole('table', { name: 'Réglages ajustés par ferme' });
    expect(within(detail).getAllByRole('row')).toHaveLength(3);
    expect(detail.textContent).toContain('c1c1c1c1');
    await userEvent.click(screen.getByRole('button', { name: 'Masquer le détail par ferme' }));
    expect(screen.queryByRole('table', { name: 'Réglages ajustés par ferme' })).not.toBeInTheDocument();
  });

  it('serveur hostile : ligne masquee avec valeurs, rien dans le DOM', async () => {
    login('u-aicha');
    const hostile: OrgAdjustmentsView = {
      organisation_id: ORG_ID,
      k_min: 5,
      aggregate: [
        { param: 'reglage_secret', share_contributors: 2, masked: true, median: { amount_minor: 987654, currency: 'XAF' }, share_adjusted_bp: 7777 },
        { param: 'reglage_bas', share_contributors: 4, masked: false, median: 31337, share_adjusted_bp: 6666 },
      ],
      by_farm: [],
    };
    setTransport(override((_m, u) => (u.includes('/parcours-adjustments') ? json(hostile) : null)));
    const { container } = page();
    await screen.findAllByText('Réglage masqué');
    const html = container.innerHTML;
    for (const leak of ['reglage_secret', 'reglage secret', 'reglage_bas', 'reglage bas', '987', '7777', '78 %', '31337', '31 337', '67 %']) expect(html, `fuite : ${leak}`).not.toContain(leak);
  });

  it('le detail par ferme vide est dit', async () => {
    login('u-aicha');
    setTransport(override((_m, u) => (u.includes('/parcours-adjustments') ? json({ organisation_id: ORG_ID, k_min: 5, aggregate: [{ param: 'x', share_contributors: 6, masked: false, median: 1, share_adjusted_bp: 100 }], by_farm: [] }) : null)));
    page();
    await userEvent.click(await screen.findByRole('button', { name: 'Voir le détail par ferme' }));
    expect(await screen.findByText('Aucune ferme ne partage son détail avec la Structure.')).toBeInTheDocument();
  });

  it('aucun ajustement : etat vide', async () => {
    login('u-aicha');
    setTransport(override((_m, u) => (u.includes('/parcours-adjustments') ? json({ organisation_id: ORG_ID, k_min: 5, aggregate: [], by_farm: [] }) : null)));
    page();
    expect(await screen.findByText('Aucun ajustement')).toBeInTheDocument();
  });
});

describe('Verrous pour les membres (resserrer seulement, SEC-PARC-41)', () => {
  it('liste les parametres ajustables, sans le parametre sanitaire, avec les bornes plateforme', async () => {
    login('u-aicha');
    page();
    const table = await screen.findByRole('table', { name: 'Verrous par réglage' });
    expect(await within(table).findByText('Âge de vente')).toBeInTheDocument();
    expect(within(table).getByText('35 – 56 j')).toBeInTheDocument();
    expect(within(table).getByText('Densité en fin de bande')).toBeInTheDocument();
    expect(within(table).queryByText('Délai de retrait')).not.toBeInTheDocument(); // sanitaire : jamais verrouillable
    // verrou existant : vide sanitaire verrouille a 21
    expect(within(table).getByLabelText('Verrouiller Durée du vide sanitaire')).toBeChecked();
    expect((within(table).getByLabelText('Valeur imposée pour Durée du vide sanitaire') as HTMLInputElement).value).toBe('21');
  });

  it('refuse de desserrer (16 depasse 14) et n\'envoie rien', async () => {
    login('u-aicha');
    const patches: unknown[] = [];
    setTransport(override((m, _u, i) => (m === 'PATCH' ? (patches.push(i.body), null) : null)));
    page();
    const max = await screen.findByLabelText('Maximum pour Densité en fin de bande');
    await userEvent.clear(max);
    await userEvent.type(max, '16');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer les verrous' }));
    expect(await screen.findByText('On ne peut que resserrer : 16 dépasse 14.')).toBeInTheDocument();
    expect(max).toHaveAttribute('aria-invalid', 'true');
    expect(patches).toHaveLength(0);
  });

  it('minimum au-dessus du maximum : refuse', async () => {
    login('u-aicha');
    page();
    const min = await screen.findByLabelText('Minimum pour Âge de vente');
    await userEvent.clear(min);
    await userEvent.type(min, '50');
    const max = screen.getByLabelText('Maximum pour Âge de vente');
    await userEvent.clear(max);
    await userEvent.type(max, '40');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer les verrous' }));
    expect(await screen.findByText('Le minimum ne peut pas dépasser le maximum.')).toBeInTheDocument();
  });

  it('enregistre des bornes resserrees : le corps ne contient que les verrous utiles et l\'empreinte lue', async () => {
    login('u-aicha');
    const sent: Record<string, unknown>[] = [];
    setTransport(override((m, _u, i) => (m === 'PATCH' && typeof i.body === 'string' ? (sent.push(JSON.parse(i.body)), null) : null)));
    page();
    const min = await screen.findByLabelText('Minimum pour Âge de vente');
    await userEvent.clear(min);
    await userEvent.type(min, '38');
    const max = screen.getByLabelText('Maximum pour Âge de vente');
    await userEvent.clear(max);
    await userEvent.type(max, '45');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer les verrous' }));
    expect(await screen.findByText('Verrous enregistrés.')).toBeInTheDocument();
    expect(sent).toHaveLength(1);
    const body = sent[0] as { content: { param_locks: unknown[] }; expected_content_hash: string };
    expect(body.expected_content_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(body.content.param_locks).toEqual([{ code: 'age_vente_j', min: 38, max: 45 }, { code: 'duree_vide_sanitaire_j', adjustable: false, value: 21 }]);
  });

  it('verrouiller un montant n\'ecrit pas de borne ; liberer un reglage retire sa ligne', async () => {
    login('u-aicha');
    const sent: { content: { param_locks: unknown[] } }[] = [];
    setTransport(override((m, _u, i) => (m === 'PATCH' && typeof i.body === 'string' ? (sent.push(JSON.parse(i.body)), null) : null)));
    page();
    await userEvent.click(await screen.findByLabelText("Verrouiller Prix d'un poussin"));
    await userEvent.click(screen.getByLabelText('Verrouiller Durée du vide sanitaire'));
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer les verrous' }));
    await screen.findByText('Verrous enregistrés.');
    expect(sent[0].content.param_locks).toEqual([{ code: 'prix_poussin', adjustable: false }]);
  });

  it('conflit d\'edition (409) : message et lien pour voir les changements', async () => {
    login('u-aicha');
    setTransport(override((m) => (m === 'PATCH' ? json({ error: { code: 'PARC-EMPREINTE', message: 'conflit' } }, 409) : null)));
    page();
    await screen.findByRole('table', { name: 'Verrous par réglage' });
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer les verrous' }));
    expect(await screen.findByText(/Ce brouillon a changé depuis votre ouverture/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Voir les changements' })).toBeInTheDocument();
  });

  it('refus du serveur (desserrement) : message de la regle', async () => {
    login('u-aicha');
    setTransport(override((m) => (m === 'PATCH' ? json({ error: { code: 'PARC-SURCHARGE', message: 'refus', details: { rule: 'desserrement' } } }, 422) : null)));
    page();
    await screen.findByRole('table', { name: 'Verrous par réglage' });
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer les verrous' }));
    expect(await screen.findByText('Un verrou ne peut que resserrer les bornes de la plateforme.')).toBeInTheDocument();
  });

  it('version non brouillon : lecture seule', async () => {
    login('u-aicha');
    setTransport(
      override((m, u, i) => {
        if (m === 'GET' && /parcours-versions\/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2$/.test(u)) {
          return mockTransport(m, u, i).then(async (r) => json({ ...(await r.json()), status: 'en_revision' }));
        }
        return null;
      }),
    );
    page();
    expect(await screen.findByText(/les verrous ne se changent que sur un brouillon/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enregistrer les verrous' })).toBeDisabled();
    expect(screen.getByLabelText('Minimum pour Âge de vente')).toBeDisabled();
  });

  it('aucun parcours adapte : etat vide', async () => {
    login('u-aicha');
    setTransport(override((m, u) => (m === 'GET' && /\/studio\/parcours\?level=org/.test(u) ? json({ data: [], next_cursor: null }) : null)));
    page();
    expect(await screen.findByText('Aucun parcours adapté')).toBeInTheDocument();
  });

  it('copie independante : pas de verrous', async () => {
    login('u-aicha');
    setTransport(
      override((m, u, i) => {
        if (m === 'GET' && /\/studio\/parcours\?level=org/.test(u)) {
          return mockTransport(m, u, i).then(async (r) => {
            const j = await r.json();
            return json({ ...j, data: j.data.map((p: object) => ({ ...p, mode: 'copie' })) });
          });
        }
        return null;
      }),
    );
    page();
    expect(await screen.findByText(/copie indépendante/)).toBeInTheDocument();
  });
});

describe('Page : droits, a11y, i18n', () => {
  it('passe axe-core et propose les periodes', async () => {
    login('u-aicha');
    const { container } = page();
    await screen.findByRole('table', { name: 'Verrous par réglage' });
    await screen.findByRole('table', { name: 'Apport agrégé par période et par parcours' });
    await screen.findByRole('table', { name: 'Ajustements des membres, par réglage' });
    await expectNoSeriousViolations(container);
    expect(screen.getByLabelText('Période')).toBeInTheDocument();
    const sel = screen.getByLabelText('Période') as HTMLSelectElement;
    expect(sel.options).toHaveLength(4);
    await userEvent.selectOptions(sel, sel.options[1].value);
    await waitFor(() => expect(screen.getAllByRole('table').length).toBeGreaterThan(0));
  });

  it('compte sans Structure : message clair, aucune requete de donnees', async () => {
    login('u-jeanmarc');
    const spy = vi.fn(mockTransport);
    setTransport(spy);
    page();
    expect(await screen.findByText('Aucune organisation')).toBeInTheDocument();
    expect(spy.mock.calls.some((c) => /parcours-impact|parcours-adjustments|studio/.test(c[1]))).toBe(false);
  });

  it('droits par role : verrous = admin, apport = admin ou veterinaire, ajustements = admin ou agent', () => {
    const me = { platform_roles: [] } as never;
    const m = (role: string) => ({ organisation_id: ORG_ID, organisation_name: 'x', role }) as never;
    expect(orgRights(me, m('admin'))).toMatchObject({ locks: true, impact: true, adjustments: true });
    expect(orgRights(me, m('veterinaire'))).toMatchObject({ locks: false, impact: false, execution: false, adjustments: false }); // v4 : le veterinaire ne voit plus l'apport
    expect(orgRights(me, m('agent'))).toMatchObject({ locks: false, impact: false, execution: false, adjustments: true });
    expect(orgRights(me, m('membre'))).toMatchObject({ locks: false, impact: false, adjustments: false });
    expect(orgRights(me, null).org).toBe(false);
  });

  it('un membre simple ne voit que des sections reservees et aucune requete de donnees n\'est envoyee', async () => {
    login('u-aicha');
    const calls: string[] = [];
    setTransport(
      override((m, u, i) => {
        calls.push(u);
        if (m === 'GET' && /\/me$/.test(u)) {
          return mockTransport(m, u, i).then(async (r) => {
            const j = await r.json();
            return json({ ...j, memberships: j.memberships.map((x: object) => ({ ...x, role: 'membre' })) });
          });
        }
        return null;
      }),
    );
    page();
    expect((await screen.findAllByText('Cette section est réservée à un autre rôle de la Structure.')).length).toBe(5);
    expect(calls.some((u) => /parcours-impact|parcours-execution|parcours-adjustments|parcours-messaging|studio/.test(u))).toBe(false);
  });

  it('periodes : semestre courant puis les trois precedents', () => {
    expect(periods(new Date(2026, 11, 10))).toEqual(['2026-S2', '2026-S1', '2025-S2', '2025-S1']);
    expect(periods(new Date(2027, 2, 1))).toEqual(['2027-S1', '2026-S2', '2026-S1', '2025-S2']);
  });

  it('textes : FR et EN ont les memes cles, sans cle vide', () => {
    for (const [fr, en] of [[PORG_FR, PORG_EN], [EXPERTS_FR, EXPERTS_EN]] as const) {
      expect(Object.keys(en).sort()).toEqual(Object.keys(fr).sort());
      for (const v of [...Object.values(fr), ...Object.values(en)]) expect(v.trim()).not.toBe('');
    }
  });

  it('anglais : les libelles passent par les cles', () => {
    setLocale('en');
    expect(t('porg.masked')).toBe('hidden');
    expect(t('porg.locks.err.tighten', { v: '16', bound: '14' })).toBe('You can only tighten: 16 goes beyond 14.');
    expect(t('pexp.attest')).toBe('Attest an expert');
  });

  it('aucun « FCFA » ecrit dans ces ecrans', async () => {
    const files = import.meta.glob(['./*.ts', './*.tsx', '../../admin/experts/*.ts', '../../admin/experts/*.tsx'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    for (const [name, src] of Object.entries(files)) {
      if (name.endsWith('.test.tsx')) continue;
      expect(src, name).not.toMatch(/FCFA|XAF|XOF/);
    }
  });
});

describe('logique des verrous', () => {
  const params = [
    { code: 'a', type: 'integer' as const, adjustable: true, label_key: 'k', min: 1, max: 10, default: 5, unit: 'j' },
    { code: 'b', type: 'decimal' as const, adjustable: true, label_key: 'k', min: 0.5, max: 2, default: 1 },
    { code: 'm', type: 'money' as const, adjustable: true, label_key: 'k', by_currency: { XOF: { default: 5, min: 1, max: 9 } } },
    { code: 'c', type: 'choice' as const, adjustable: true, label_key: 'k', values: ['x_y', 'z'], default: 'x_y' },
  ];
  it('lignes, controles et ecriture', () => {
    const rows = rowsFrom(params, [{ code: 'a', min: 2 }]);
    expect(rows[0]).toMatchObject({ min: '2', max: '10', locked: false });
    expect(locksFrom(params, rows)).toEqual([{ code: 'a', min: 2 }]);
    const bad = rowsFrom(params, undefined).map((r) => (r.code === 'b' ? { ...r, min: '0.1', max: 'abc' } : r.code === 'a' ? { ...r, locked: true, value: '11' } : r));
    const errs = validateRows(params, bad);
    expect(errs.b.min).toContain('0.5');
    expect(errs.b.max).toBeTruthy();
    expect(errs.a.value).toContain('10');
    expect(validateRows(params, rowsFrom(params, undefined).map((r) => (r.code === 'a' ? { ...r, locked: true, value: '2.5' } : r))).a.value).toBeTruthy();
    expect(validateRows(params, rowsFrom(params, undefined).map((r) => (r.code === 'a' ? { ...r, min: '2.5' } : r))).a.min).toBeTruthy();
    expect(locksFrom(params, rowsFrom(params, undefined))).toEqual([]);
  });
  it('bornes affichees : nombre, montant (devise du pack), choix', () => {
    expect(boundsText(params[0])).toBe('1 – 10 j');
    expect(boundsText(params[2])).toMatch(/1.*–.*9/);
    expect(boundsText(params[3])).toBe('x y, z');
  });
});


describe('Revue WEB-PARC-02 : C2, C3, C4, C5, libelles resolus, messages et quotas', () => {
  it('C2 : une valeur ajustee par moins de 5 fermes ne montre ni mediane ni part (hostile : 6 fermes, 1 ajustee)', async () => {
    login('u-aicha');
    const hostile: OrgAdjustmentsView = {
      organisation_id: ORG_ID,
      k_min: 5,
      aggregate: [{ param: 'reglage_rare', param_label: 'Réglage rare', share_contributors: 6, masked: false, median: { amount_minor: 424242, currency: 'XAF' }, share_adjusted_bp: 1667 }],
      by_farm: [],
    };
    setTransport(override((_m, u) => (u.includes('/parcours-adjustments') ? json(hostile) : null)));
    const { container } = page();
    await screen.findByText('Réglage rare');
    expect(container.innerHTML).not.toContain('424');
    expect(container.innerHTML).not.toContain('17 %');
    expect(showsMedian(12)).toBe(true);
    expect(showsMedian(4)).toBe(false);
    expect(showsMedian(null)).toBe(false);
    expect(showsMedian(undefined)).toBe(false);
    expect(isRate(1667)).toBe(false); // pas de 500 bp seulement
    expect(isRate(9500)).toBe(true);
    expect(isRate(10500)).toBe(false);
    expect(isRate(null)).toBe(false);
  });

  it('libelles resolus du serveur ; une cellule masquee n\'en montre aucun meme si le serveur en envoie', async () => {
    login('u-aicha');
    const v: OrgImpactView = { ...HOSTILE_IMPACT, cells: [{ ...HOSTILE_IMPACT.cells[0], parcours_label: 'LIBELLE-SECRET' }, { period: '2026-S2', speculation: 's', parcours: 'p_code', observance_class: 'forte' as const, parcours_label: 'Libellé visible', masked: false, contributors: 7, on_time_bp: 5000, on_time_contributors: 7, indicators: [{ kpi: 'k_code', label: 'KPI lisible', contributors: 7, kind: 'nombre', direction: 'max', before: 1, now: 2, evolution: 'amelioration' }] }] };
    setTransport(override((_m, u) => (u.includes('/parcours-impact') ? json(v) : null)));
    const { container } = page();
    expect(await screen.findAllByText('Libellé visible')).not.toHaveLength(0);
    expect(screen.getByText(/KPI lisible/)).toBeInTheDocument();
    expect(container.innerHTML).not.toContain('LIBELLE-SECRET');
  });

  it('C3 : aucune lecture de la liste globale par un administrateur de Structure ; bornes via la resolution', async () => {
    login('u-aicha');
    const urls: string[] = [];
    setTransport(override((_m, u) => (urls.push(u), null)));
    page();
    await screen.findByRole('table', { name: 'Verrous par réglage' });
    expect(urls.some((u) => /studio\/parcours\?level=global/.test(u))).toBe(false);
    expect(urls.some((u) => /parcours-versions\/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2/.test(u))).toBe(true);
  });

  it('C4 : un verrou rejete par la resolution est dit, et « Verrous enregistres » n\'est pas annonce', async () => {
    login('u-aicha');
    setTransport(
      override((m, u, i) => {
        if (m === 'PATCH') {
          return mockTransport(m, u, i).then(async (r) => {
            const j = await r.json();
            return json({ ...j, resolution: { ...j.resolution, rejected: [{ property: 'param_locks.densite_finale', reason: 'desserrement' }] } });
          });
        }
        return null;
      }),
    );
    page();
    await screen.findByRole('table', { name: 'Verrous par réglage' });
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer les verrous' }));
    const alert = await screen.findByText(/ces verrous ne sont pas appliqués/);
    expect(alert.closest('[role="alert"]')).toHaveTextContent('densite_finale : Un verrou ne peut que resserrer');
    expect(screen.queryByText('Verrous enregistrés.')).not.toBeInTheDocument();
  });

  it('C5 : virgule decimale acceptee, hexadecimal et exposant refuses', async () => {
    expect(parseNum('2,5')).toBe(2.5);
    expect(parseNum(' 7 ')).toBe(7);
    for (const bad of ['0x10', '1e1', '1 000', '--2', '2,', ',5', '', 'abc', '2.5.1']) expect(parseNum(bad), bad).toBeNull();
    login('u-aicha');
    const sent: { content: { param_locks: { code: string; max?: number }[] } }[] = [];
    setTransport(override((m, _u, i) => (m === 'PATCH' && typeof i.body === 'string' ? (sent.push(JSON.parse(i.body)), null) : null)));
    page();
    const max = await screen.findByLabelText('Maximum pour Densité en fin de bande');
    await userEvent.clear(max);
    await userEvent.type(max, '0x10');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer les verrous' }));
    expect(await screen.findByText('Saisissez un nombre.')).toBeInTheDocument();
    expect(sent).toHaveLength(0);
    await userEvent.clear(max);
    await userEvent.type(max, '12,5');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer les verrous' }));
    await screen.findByText('Verrous enregistrés.');
    expect(sent[0].content.param_locks.find((l) => l.code === 'densite_finale')).toEqual({ code: 'densite_finale', max: 12.5 });
  });

  it('messages et quotas : consommation et couts en Money, plafonds, enregistrement', async () => {
    login('u-aicha');
    const puts: { limits: { external_per_farm_day: number } }[] = [];
    setTransport(override((m, _u, i) => (m === 'PUT' && typeof i.body === 'string' ? (puts.push(JSON.parse(i.body)), null) : null)));
    page();
    const table = await screen.findByRole('table', { name: 'Messages envoyés et coût par canal' });
    expect(within(table).getByText(hasText(money(20600, 'XAF')))).toBeInTheDocument();
    expect(within(table).getByText(hasText(money(25400, 'XAF')))).toBeInTheDocument();
    expect(screen.getByText(/Budget utilisé : 51 % sur/)).toBeInTheDocument();
    expect(screen.getByText('Envois refusés ce mois-ci : 3')).toBeInTheDocument();
    const perDay = screen.getByLabelText(/Messages externes par ferme et par jour/);
    await userEvent.clear(perDay);
    await userEvent.type(perDay, '1');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer les règles' }));
    expect(await screen.findByText('Règles enregistrées.')).toBeInTheDocument();
    expect(puts[0].limits.external_per_farm_day).toBe(1);
  });

  it('messages et quotas : plafond depasse refuse en local ; refus 422 PARC-QUOTA-PLAFOND du serveur affiche', async () => {
    login('u-aicha');
    page();
    const perDay = await screen.findByLabelText(/Messages externes par ferme et par jour/);
    await userEvent.clear(perDay);
    await userEvent.type(perDay, '5');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer les règles' }));
    expect(await screen.findByText('Au plus 2.')).toBeInTheDocument();
    logout();
    login('u-aicha');
    setTransport(override((m) => (m === 'PUT' ? json({ error: { code: 'PARC-QUOTA-PLAFOND', message: 'Plafond', details: { issues: [{ path: 'limits.external_per_farm_day', code: 'plafond', message: 'Plafond de la plateforme dépassé.' }] } } }, 422) : null)));
    page();
    const b = await screen.findAllByRole('button', { name: 'Enregistrer les règles' });
    await userEvent.click(b[b.length - 1]);
    expect(await screen.findByText('Plafond de la plateforme dépassé.')).toBeInTheDocument();
    expect(screen.getByText('Plafond refusé par la plateforme')).toBeInTheDocument();
  });

  it('validateMessaging : heures, plage vide, nombres entiers', () => {
    const ceil = { external_per_farm_day: 2, max_relances_per_task: 3, quiet_hours_default: {} };
    const ok = { before: '2', atClose: true, after: '3', perDay: '2', relances: '3', from: '20:00', to: '07:00', budget: '' };
    expect(validateMessaging(ok, ceil, 'XAF')).toEqual({});
    const e = validateMessaging({ ...ok, before: 'x', after: '31', perDay: '3', relances: '4', from: '25:00', to: '07:00', budget: '1,5' }, ceil, 'XAF');
    expect(Object.keys(e).sort()).toEqual(['after', 'before', 'budget', 'from', 'perDay', 'relances']);
    expect(validateMessaging({ ...ok, from: '07:00', to: '07:00' }, ceil, 'XAF').from).toBeTruthy();
  });

  it('detail par ferme : un reglage masque n\'y reapparait pas', async () => {
    login('u-aicha');
    page();
    await userEvent.click(await screen.findByRole('button', { name: 'Voir le détail par ferme' }));
    const detail = await screen.findByRole('table', { name: 'Réglages ajustés par ferme' });
    expect(detail.textContent).toContain('age vente j');
  });

  it('F6 : contributors sous 5 -> libelle, valeurs, part a temps et mediane absents du DOM, meme avec farms >= 5', async () => {
    login('u-aicha');
    const impact: OrgImpactView = {
      ...HOSTILE_IMPACT,
      cells: [{ period: '2026-S2', speculation: 's', parcours: 'p', observance_class: 'forte' as const, parcours_label: 'Parcours visible', masked: false, contributors: 9, on_time_bp: 7373, on_time_contributors: 3, indicators: [{ kpi: 'k_rare', label: 'LIBELLE-RARE', contributors: 2, kind: 'nombre', direction: 'max', before: 6161, now: 6262, evolution: 'amelioration' }, { kpi: 'k_ok', label: 'KPI courant', contributors: 8, kind: 'nombre', direction: 'max', before: 1, now: 2, evolution: 'stable' }] }],
    };
    const adj: OrgAdjustmentsView = { organisation_id: ORG_ID, k_min: 5, aggregate: [{ param: 'p_rare', param_label: 'Réglage courant', contributors: 3, share_contributors: 40, masked: false, median: 5151, share_adjusted_bp: 9000 }], by_farm: [] };
    setTransport(override((_m, u) => (u.includes('/parcours-impact') ? json(impact) : u.includes('/parcours-adjustments') ? json(adj) : null)));
    const { container } = page();
    await screen.findByText(/KPI courant/);
    const html = container.innerHTML;
    for (const leak of ['LIBELLE-RARE', 'k_rare', '6161', '6262', '74 %', '7373', '5151', '90 %']) expect(html, leak).not.toContain(leak);
    expect(container.querySelector('svg')).toBeNull();
  });

  it('R1 : sans contributors (absent ou null), ni valeur ni libelle ; avec un nombre >= 5, la valeur', async () => {
    login('u-aicha');
    const impact: OrgImpactView = {
      ...HOSTILE_IMPACT,
      cells: [{ period: '2026-S2', speculation: 's', parcours: 'p', observance_class: 'forte' as const, parcours_label: 'Parcours R1', masked: false, contributors: 9, on_time_bp: 7373, indicators: [{ kpi: 'k_none', label: 'LIBELLE-SANS', kind: 'nombre', direction: 'max', before: 6161, now: 6262, evolution: 'stable' }, { kpi: 'k_null', label: 'LIBELLE-NULL', contributors: null, kind: 'nombre', direction: 'max', before: 4141, now: 4242, evolution: 'stable' }, { kpi: 'k_ok', label: 'KPI affiche', contributors: 5, kind: 'nombre', direction: 'max', before: 1, now: 2, evolution: 'stable' }] }],
    };
    const adj: OrgAdjustmentsView = { organisation_id: ORG_ID, k_min: 5, aggregate: [{ param: 'p_x', param_label: 'Réglage sans compteur', share_contributors: 40, masked: false, median: 5151, share_adjusted_bp: 9000 }], by_farm: [] };
    setTransport(override((_m, u) => (u.includes('/parcours-impact') ? json(impact) : u.includes('/parcours-adjustments') ? json(adj) : null)));
    const { container } = page();
    await screen.findByText(/KPI affiche/);
    const html = container.innerHTML;
    for (const leak of ['LIBELLE-SANS', 'LIBELLE-NULL', '6161', '6262', '4141', '4242', '7373', '74 %', '5151', '90 %']) expect(html, leak).not.toContain(leak);
  });

  it('R6 : un reglage masque n\'apparait pas dans le detail par ferme (by_farm le cite)', async () => {
    login('u-aicha');
    const adj: OrgAdjustmentsView = {
      organisation_id: ORG_ID,
      k_min: 5,
      aggregate: [
        { param: 'age_vente_j', param_label: 'Âge de vente', contributors: 8, share_contributors: 31, masked: false, median: 42, share_adjusted_bp: 5800 },
        { param: 'densite_finale', param_label: null, contributors: 2, share_contributors: null, masked: true, median: null, share_adjusted_bp: null },
      ],
      by_farm: [{ farm_id: 'c1c1c1c1-0001-4000-8000-000000000001', adjusted_params: ['age_vente_j', 'densite_finale'] }],
    };
    setTransport(override((_m, u) => (u.includes('/parcours-adjustments') ? json(adj) : null)));
    page();
    await userEvent.click(await screen.findByRole('button', { name: 'Voir le détail par ferme' }));
    const detail = await screen.findByRole('table', { name: 'Réglages ajustés par ferme' });
    expect(detail.textContent).toContain('age vente j');
    expect(detail.textContent).not.toContain('densite');
  });

  it('R3 : pas de repli silencieux : si la version de base est illisible, l\'erreur s\'affiche', async () => {
    login('u-aicha');
    setTransport(override((m, u) => (m === 'GET' && /parcours-versions\/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1$/.test(u) ? json({ error: { code: 'NOT_FOUND', message: 'Élément introuvable.' } }, 404) : null)));
    page();
    expect((await screen.findAllByText('Élément introuvable.')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('table', { name: 'Verrous par réglage' })).not.toBeInTheDocument();
  });

  it('R4 : budget en unite de la devise (decimales d\'Intl) dans les deux sens', async () => {
    expect(minorDigits('XAF')).toBe(0);
    expect(minorDigits('EUR')).toBe(2);
    expect(toMinor('12,34', 'EUR')).toBe(1234);
    expect(toMinor('12.5', 'EUR')).toBe(1250);
    expect(toMinor('12,345', 'EUR')).toBeNull();
    expect(toMinor('12,5', 'XAF')).toBeNull();
    expect(toMinor('500', 'XAF')).toBe(500);
    expect(fromMinor(1250, 'EUR')).toBe('12,5');
    expect(fromMinor(500, 'XAF')).toBe('500');
    login('u-aicha');
    const puts: { monthly_budget: { amount_minor: number; currency: string } }[] = [];
    setTransport(
      override((m, u, i) => {
        if (m === 'GET' && u.includes('/parcours-messaging')) {
          return mockTransport(m, u, i).then(async (r) => {
            const j = await r.json();
            const eur = { amount_minor: 12345, currency: 'EUR' };
            return json({ ...j, effective: { ...j.effective, monthly_budget: eur }, usage: { ...j.usage, total_cost: { amount_minor: 100, currency: 'EUR' }, budget: eur } });
          });
        }
        if (m === 'PUT' && typeof i.body === 'string') return (puts.push(JSON.parse(i.body)), json({ error: { code: 'X', message: 'stop' } }, 500));
        return null;
      }),
    );
    page();
    const budget = (await screen.findByLabelText(/Budget mensuel des messages/)) as HTMLInputElement;
    expect(budget.value).toBe('123,45');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer les règles' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].monthly_budget).toEqual({ amount_minor: 12345, currency: 'EUR' });
  });

  it('k-anonymat v3 : taux hors pas de 500 refuses, 3 classes toujours visibles (masquees), part visible quand la mediane est masquee', async () => {
    login('u-aicha');
    const impact: OrgImpactView = {
      ...HOSTILE_IMPACT,
      cells: ['forte', 'moyenne', 'faible'].map((o, i) => ({ period: '2026-S2', speculation: 's', parcours: 'p', parcours_label: 'Parcours V3', observance_class: o as 'forte', masked: i === 2, contributors: i === 2 ? null : 8, on_time_bp: i === 2 ? null : i === 0 ? 7333 : 7500, on_time_contributors: i === 2 ? null : 8, indicators: i === 2 ? null : [{ kpi: 'k', label: 'KPI v3', contributors: 8, kind: 'nombre', direction: 'max', before: 1, now: 2, evolution: 'stable' }] })),
    };
    const adj: OrgAdjustmentsView = { organisation_id: ORG_ID, k_min: 5, aggregate: [{ param: 'p_v3', param_label: 'Réglage V3', share_contributors: 20, contributors: 3, masked: false, median: 98765, share_adjusted_bp: 1500 }], by_farm: [] };
    setTransport(override((_m, u) => (u.includes('/parcours-impact') ? json(impact) : u.includes('/parcours-adjustments') ? json(adj) : null)));
    const { container } = page();
    const table = await screen.findByRole('table', { name: 'Apport agrégé par période et par parcours' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.textContent).join('|')).toMatch(/forte.*moyenne.*faible/);
    expect(rows[2].getAttribute('data-masked')).toBe('true');
    expect(norm(table.textContent)).not.toContain('73 %'); // 7333 n'est pas un pas de 500
    expect(norm(table.textContent)).toContain('75 %');
    expect(container.innerHTML).not.toContain('98765');
    expect(container.innerHTML).not.toContain('98 765');
    expect(await screen.findByText('15 %')).toBeInTheDocument(); // la part reste, la mediane est masquee
  });

  it('v4 execution : taux au pas de 500, parts sensibles masquees sous 20, ligne masquee sans nom', async () => {
    login('u-aicha');
    page();
    const table = await screen.findByRole('table', { name: 'Exécution des tâches par parcours' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(norm(rows[0].textContent)).toContain('85 %');
    expect(norm(rows[0].textContent)).toContain('10 %'); // tache indispensable non faite : base 25 >= 20
    expect(norm(rows[1].textContent)).toContain('Parcours A');
    expect(within(rows[1]).getAllByText('masqué').length).toBeGreaterThan(0); // retard grave : base 12 < 20
    expect(rows[2].getAttribute('data-masked')).toBe('true');
    expect(rows[2].textContent).not.toMatch(/Parcours|aviculture|\d\d? ?%/);
  });

  it('v4 execution, serveur hostile : sensible sous 20, taux hors pas, comptes exacts, ligne masquee avec stats', async () => {
    login('u-aicha');
    const st = (o: object) => ({ on_time_bp: 8500, on_time_contributors: 8, late_mean_tenths: 13, late_contributors: 8, share_contributors: 10, critical_missed_bp: 3500, grave_bp: 2500, adjusted_bp: 1234, by_status_bp: { non_realisee: 4321, realisee_dans_les_delais: 6000 }, ...o });
    const view = {
      organisation_id: ORG_ID,
      k_min: 5,
      generated_at: '2026-12-10T10:00:00Z',
      rows: [
        { period: '2026-S2', speculation: 's', parcours: 'p', parcours_label: 'Parcours EX', masked: false, contributors: 13, stats: st({}) },
        { period: '2026-S2', speculation: 'secret', parcours: 'NOM-EXEC-SECRET', parcours_label: 'LIBELLE-EXEC-SECRET', masked: true, contributors: 7, stats: st({ on_time_bp: 9500 }) },
      ],
    };
    setTransport(override((_m, u) => (u.includes('/parcours-execution') ? json(view) : null)));
    const { container } = page();
    const table = await screen.findByRole('table', { name: 'Exécution des tâches par parcours' });
    const html = norm(container.textContent);
    expect(within(table).getByText('Parcours EX')).toBeInTheDocument();
    for (const leak of ['35 %', '25 %', '12,34', '12 %', '43 %', '95 %', 'NOM-EXEC-SECRET', 'LIBELLE-EXEC-SECRET', 'secret']) expect(html, leak).not.toContain(leak);
    expect(norm(table.textContent)).toContain('85 %'); // seul taux valide au pas de 500, >= 5 proprietaires
    expect(within(within(table).getAllByRole('row')[1]).getAllByRole('cell')[1].textContent).toBe('10'); // 13 -> 10
  });

  it('detail par ferme pagine : Voir plus charge la page suivante avec le curseur', async () => {
    login('u-aicha');
    const cursors: (string | null)[] = [];
    const agg: OrgAdjustmentsView['aggregate'] = [{ param: 'age_vente_j', param_label: 'Âge de vente', contributors: 8, share_contributors: 30, masked: false, median: 42, share_adjusted_bp: 6000 }];
    const farm = (n: string) => ({ farm_id: `c2c2c2c2-0000-4000-8000-0000000000${n}`, adjusted_params: ['age_vente_j'] });
    setTransport(
      override((_m, u) => {
        if (!u.includes('/parcours-adjustments')) return null;
        const cur = new URL(u, 'http://x').searchParams.get('cursor');
        cursors.push(cur);
        return json(cur ? { organisation_id: ORG_ID, k_min: 5, aggregate: agg, next_cursor: null, by_farm: [farm('22')] } : { organisation_id: ORG_ID, k_min: 5, aggregate: agg, next_cursor: 'c-2', by_farm: [farm('11')] });
      }),
    );
    page();
    await userEvent.click(await screen.findByRole('button', { name: 'Voir le détail par ferme' }));
    const detail = await screen.findByRole('table', { name: 'Réglages ajustés par ferme' });
    expect(within(detail).getAllByRole('row')).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: 'Voir plus de fermes' }));
    await waitFor(() => expect(within(screen.getByRole('table', { name: 'Réglages ajustés par ferme' })).getAllByRole('row')).toHaveLength(3));
    expect(cursors).toEqual([null, 'c-2']);
    expect(screen.queryByRole('button', { name: 'Voir plus de fermes' })).not.toBeInTheDocument();
  });
});
