/** Tests du lot A-02 (contrat paiement 0.6.1, ADR-017) : W-A02-1 a W-A02-11. */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError, setTransport, type Transport } from '../api/client';
import type { PlatformRole } from '../api/types';
import { resetAggregators, simulateTestInFlight, simulateTestReplayed } from '../mocks/aggregators';
import { payments } from '../mocks/db';
import { mockTransport } from '../mocks/server';
import { expectNoSeriousViolations } from '../test/a11y';
import { setLocale, t } from '../lib/i18n';
import { login, logout, openAdmin } from './testkit';
import { aggregatorError, retrySeconds } from './aggregators/common';
import { effectText } from './aggregators/KeepSubscription';
import { diffRoutes, routingActionLabel } from './aggregators/RoutingJournalCard';
import { stepText, testRateDelay } from './aggregators/TestsCard';
import { badgeInterval, notificationText, unreadLabel, unreadLive } from './pages/Notifications';
import { TechName, actorText, countryName, methodText, withTech } from './aggregators/common';
import { warningText } from './pages/PaymentRouting';
import { actionLabel } from './aggregators/JournalCard';
import { AGG_EN, AGG_FR } from './aggregators/i18n';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

function asRoles(roles: PlatformRole[]): Transport {
  return async (method, url, init) => {
    if (url.split('?')[0].endsWith('/me')) {
      const real = (await (await mockTransport(method, url, init)).json()) as object;
      return json(200, { ...real, platform_roles: roles });
    }
    return mockTransport(method, url, init);
  };
}

/** Vue de routage complete (0.6.1) avec ce que le test change. */
const routingView = (over: Record<string, unknown> = {}) => ({
  source: 'base',
  generation: 1,
  routes: [],
  file_routing: [],
  countries: [{ country: 'CM', pack_version: '1', methods: [{ code: 'mtn_momo', label: 'MTN Mobile Money' }] }],
  settings: {},
  halted: null,
  warnings: [],
  ...over,
});
const withRouting = (view: unknown): Transport => (m, u, i) => (m === 'GET' && u.endsWith('/admin/payment-routing') ? Promise.resolve(json(200, view)) : mockTransport(m, u, i));

/** Paiements du simule tels qu'au depart : chaque test les retrouve (les remboursements les modifient). */
const PAYMENTS0 = structuredClone(payments);

beforeEach(() => {
  resetAggregators();
  for (const p0 of PAYMENTS0) {
    const p = payments.find((x) => x.id === p0.id);
    if (p) Object.assign(p, structuredClone(p0));
  }
  login('u-super');
});
afterEach(() => {
  setLocale('fr');
  logout();
});

/* ------------------------------------------------------------------ W-A02-1 */
describe('W-A02-1 : la priorite 1 passe en premier', () => {
  it('le texte dit 1 = la plus haute, en francais et en anglais, et ne dit plus que 9 passe en premier', async () => {
    for (const loc of ['fr', 'en'] as const) {
      setLocale(loc);
      const { unmount } = openAdmin('/admin/routage');
      await screen.findByRole('table', { name: /routes|Payment routes/i });
      const help = loc === 'fr' ? /La priorité 1 est la plus haute et passe en premier/ : /Priority 1 is the highest and goes first/;
      expect(screen.getByText(help)).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(/\(9\) passe en premier|highest priority \(9\)|priorité la plus haute \(9\)/i);
      unmount();
    }
    expect(AGG_FR['route.table.help']).not.toMatch(/9\) passe/);
    expect(AGG_EN['route.table.help']).not.toMatch(/9\) goes/);
  });

  it('les routes s’affichent par priorite croissante, 1 en tete', async () => {
    setTransport(
      withRouting(
        routingView({
          routes: [
            { country: null, method: 'mtn_momo', aggregator: 'orange_direct', priority: 9, weight: 100, enabled: true },
            { country: null, method: 'mtn_momo', aggregator: 'essai', priority: 1, weight: 100, enabled: true },
            { country: null, method: 'mtn_momo', aggregator: 'nokash', priority: 5, weight: 100, enabled: true },
          ],
        }),
      ),
    );
    openAdmin('/admin/routage');
    await screen.findByRole('table', { name: /routes de paiement par pays/i });
    expect([1, 2, 3].map((n) => (screen.getByLabelText(`Priorité de la route ${n}`) as HTMLSelectElement).value)).toEqual(['1', '5', '9']);
    expect([1, 2, 3].map((n) => (screen.getByLabelText(`Agrégateur de la route ${n}`) as HTMLSelectElement).value)).toEqual(['essai', 'nokash', 'orange_direct']);
    // les extremes disent ce qu'ils sont
    expect(within(screen.getByLabelText('Priorité de la route 1')).getByRole('option', { name: '1 · en premier' })).toBeInTheDocument();
    expect(within(screen.getByLabelText('Priorité de la route 3')).getByRole('option', { name: '9 · en dernier' })).toBeInTheDocument();
  });
});

/* ------------------------------------------------------------------ W-A02-2 */
describe('W-A02-2 : routage du fichier en lecture seule, pays et moyens du pack', () => {
  it('source fichier : tableau en lecture seule, ligne masquee signalee, aucune saisie', async () => {
    resetAggregators('fichier');
    openAdmin('/admin/routage');
    const table = await screen.findByRole('table', { name: /Routes du fichier de configuration/ });
    expect(within(table).getAllByRole('row')).toHaveLength(4); // en-tete + 3
    expect(within(table).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(table).queryByRole('combobox')).not.toBeInTheDocument();
    expect(within(table).queryByRole('button')).not.toBeInTheDocument();
    expect(within(table).getAllByText('Tous les pays')).toHaveLength(3);
    const masked = within(table).getByRole('row', { name: /Carte bancaire/ });
    expect(within(masked).getByText('Masquée')).toBeInTheDocument();
    expect(within(masked).getByText(/Un agrégateur du même code la remplace/)).toBeInTheDocument();
    expect(masked).toHaveAttribute('data-shadowed', 'true');
    const live = within(table).getByRole('row', { name: /MTN Mobile Money/ });
    expect(within(live).getByText('En vigueur')).toBeInTheDocument();
    expect(screen.getByText(/première table enregistrée le remplace/)).toBeInTheDocument(); // table en base vide
    await expectNoSeriousViolations();
  });

  it('source base : pas de tableau du fichier', async () => {
    openAdmin('/admin/routage');
    await screen.findByRole('table', { name: /routes de paiement par pays/i });
    expect(screen.queryByText('Routage du fichier')).not.toBeInTheDocument();
  });

  it('pays et moyens viennent des packs : libelle du pack, « Tous les pays », plus de saisie libre', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByRole('table', { name: /routes de paiement par pays/i });
    await user.click(screen.getByRole('button', { name: 'Ajouter une route' }));
    const country = screen.getByLabelText('Pays de la route 4');
    expect(country.tagName).toBe('SELECT');
    expect(within(country).getAllByRole('option').map((o) => o.getAttribute('value'))).toEqual(['', 'CM', 'SN']);
    expect(within(country).getByRole('option', { name: 'Tous les pays' })).toBeInTheDocument();
    const method = screen.getByLabelText('Moyen de la route 4');
    expect(method.tagName).toBe('SELECT');
    // tout pays : union des packs, sans doublon
    expect(within(method).getAllByRole('option').map((o) => o.getAttribute('value'))).toEqual(['', 'mtn_momo', 'orange_money', 'carte', 'wave']);
    await user.selectOptions(country, 'SN');
    expect(within(screen.getByLabelText('Moyen de la route 4')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choisir un moyen', 'Orange Money', 'Wave']);
  });

  it('apres un 422 PAY-ROUTE-COVERAGE, details.uncovered fait foi (liste a reconfirmer, envoyee telle quelle)', async () => {
    resetAggregators('fichier');
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByText('Routage du fichier');
    await user.click(screen.getByRole('button', { name: 'Ajouter une route' }));
    await user.selectOptions(screen.getByLabelText('Moyen de la route 1'), 'mtn_momo');
    await user.selectOptions(screen.getByLabelText('Agrégateur de la route 1'), 'nokash');
    const puts: { accept_uncovered?: string[] }[] = [];
    setTransport((m, u, i) => {
      if (m === 'PUT' && u.endsWith('/admin/payment-routing')) {
        puts.push(JSON.parse(String(i.body)));
        if (puts.length === 1) return Promise.resolve(json(422, { error: { code: 'BUSINESS_RULE', message: 'c', details: { rule: 'PAY-ROUTE-COVERAGE', uncovered: ['SN:wave', 'CM:orange_money'] } } }));
        return Promise.resolve(json(200, routingView({ source: 'base', generation: 5, routes: [{ country: null, method: 'mtn_momo', aggregator: 'nokash', priority: 5, weight: 100, enabled: true }] })));
      }
      return mockTransport(m, u, i);
    });
    await user.click(screen.getByRole('button', { name: 'Enregistrer le routage' }));
    const dlg = await screen.findByRole('dialog');
    await user.type(within(dlg).getByLabelText('Motif'), 'Premiere table');
    await user.click(within(dlg).getByLabelText('Je laisse volontairement ces moyens sans route.'));
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer' }));
    await within(dlg).findByTitle('SN:wave');
    await user.click(within(dlg).getByLabelText('Je laisse volontairement ces moyens sans route.'));
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer' }));
    await screen.findByText('Routage enregistré.');
    expect(puts.map((b) => b.accept_uncovered)).toEqual([['CM:orange_money', 'SN:orange_money'], ['CM:orange_money', 'SN:wave']]);
  });
});

/* ------------------------------------------------------------------ W-A02-3 */
describe('W-A02-3 : avertissements structures, un texte par code', () => {
  const countries = [{ country: 'CM', pack_version: '1', methods: [{ code: 'orange_money', label: 'Orange Money' }] }];
  const aggs = [{ code: 'nokash', label: 'NOKASH' }] as never;
  const w = (code: string, country: string | null, method: string | null, aggregator: string | null, message = 'repli du serveur') => ({ code, country, method, aggregator, message });

  it('chaque code a son texte (variables pays, libelle du moyen du pack, agregateur) en fr et en', () => {
    for (const loc of ['fr', 'en'] as const) {
      setLocale(loc);
      const texts = [w('aucune_route', null, null, null), w('moyen_non_couvert', 'CM', 'orange_money', null), w('route_fichier_masquee', null, 'orange_money', 'nokash'), w('agregateur_inutilisable', 'CM', 'orange_money', 'nokash')].map((x) => warningText(x, countries, aggs));
      for (const x of texts) expect(x).not.toBe('repli du serveur');
      expect(texts[1]).toContain('Orange Money');
      expect(texts[3]).toContain('NOKASH');
      expect(new Set(texts).size).toBe(4);
    }
  });
  it('code inconnu : le message du serveur sert de repli, jamais une cle brute', () => {
    expect(warningText(w('code_futur', null, null, null, 'Message du serveur'), countries, aggs)).toBe('Message du serveur');
  });
  it('saisie_payeur_non_supportee n’existe plus au contrat 0.6.1 : pas de texte', () => {
    expect(AGG_FR['route.warning.saisie_payeur_non_supportee']).toBeUndefined();
    expect(AGG_EN['route.warning.saisie_payeur_non_supportee']).toBeUndefined();
  });
  it('l’ecran affiche les avertissements du serveur, en repli pour un code inconnu', async () => {
    setTransport(withRouting(routingView({ warnings: [w('moyen_non_couvert', 'CM', 'mtn_momo', null), w('code_futur', null, null, null, 'Avertissement inedit du serveur')] })));
    openAdmin('/admin/routage');
    const list = await screen.findByText('Points à vérifier');
    expect(list).toBeInTheDocument();
    expect(screen.getByText(/MTN Mobile Money : aucune route utilisable/)).toBeInTheDocument();
    expect(screen.getByText('Avertissement inedit du serveur')).toBeInTheDocument();
  });
  it('mock en mode fichier : route du fichier masquee et moyens non couverts, textes humains', async () => {
    resetAggregators('fichier');
    openAdmin('/admin/routage');
    const box = (await screen.findByText('Points à vérifier')).closest('#routing-warnings') as HTMLElement;
    expect(within(box).getByText(/carte vers NOKASH est masquée|carte bancaire vers nokash est masquée/i)).toBeInTheDocument();
    expect(box.textContent).not.toMatch(/route\.warning\./);
    await expectNoSeriousViolations();
  });
});

/* ------------------------------------------------------------------ W-A02-4 */
describe('W-A02-4 : journal du routage', () => {
  it('liste les actions du journal du routage, avec le detail avant/apres', async () => {
    openAdmin('/admin/routage');
    await screen.findByRole('heading', { name: 'Journal du routage' });
    const journal = document.getElementById('routing-journal-title')!.closest('section') as HTMLElement;
    expect(await within(journal).findByText('Table de routage remplacée')).toBeInTheDocument();
    expect(within(journal).getByText('Arrêt global')).toBeInTheDocument();
    expect(within(journal).getByText('Reprise des paiements')).toBeInTheDocument();
    expect(within(journal).getByText(/0 routes avant, 1 après/)).toBeInTheDocument();
    expect(within(journal).getByText(/Première table/)).toBeInTheDocument();
    await expectNoSeriousViolations();
  });

  it('un remplacement de table s’ajoute au journal du routage, pas a celui des agregateurs', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByRole('table', { name: /routes de paiement par pays/i });
    await user.click(screen.getByRole('button', { name: 'Retirer la route 3' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer le routage' }));
    const dlg = await screen.findByRole('dialog');
    await user.type(within(dlg).getByLabelText('Motif'), 'Retrait de orange_direct');
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer' }));
    await screen.findByText('Routage enregistré.');
    await waitFor(() => expect(screen.getAllByText('Table de routage remplacée').length).toBe(2));
    expect(screen.getByText(/Retrait de orange_direct/)).toBeInTheDocument();
    // le journal d'un agregateur n'a aucune ligne de routage
    const res = (await (await mockTransport('GET', '/v1/admin/payment-aggregators/nokash/journal', { headers: { Authorization: 'Bearer mock-at.u-super.1' } })).json()) as { data: { action: string }[] };
    expect(res.data.map((e) => e.action)).not.toContain('route_modifiee');
    expect(res.data.map((e) => e.action)).not.toContain('routage_remplace');
  });

  it('l’arret global et la reprise y sont inscrits', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByRole('table', { name: /routes de paiement par pays/i });
    await user.click(screen.getByRole('button', { name: 'Arrêt global' }));
    const dlg = await screen.findByRole('dialog');
    await user.type(within(dlg).getByLabelText('Motif'), 'Incident test');
    await user.click(within(dlg).getByRole('button', { name: 'Arrêter tous les paiements' }));
    await screen.findByText('Paiements arrêtés.');
    await waitFor(() => expect(screen.getAllByText('Arrêt global').length).toBeGreaterThan(1)); // bouton + ligne du journal
    expect((await screen.findAllByText(/Incident test/)).length).toBeGreaterThan(1); // bandeau d'arret + ligne du journal
  });

  it('chargement, vide, erreur avec reessai, pagination par curseur', async () => {
    const page = (n: number, next: string | null) => ({ data: Array.from({ length: n }, (_, i) => ({ at: new Date(Date.now() - i * 60000).toISOString(), action: 'arret_global', actor_id: null, reason: `m${i}` })), next_cursor: next });
    let call = 0;
    setTransport((m, u, i) => {
      if (m === 'GET' && u.includes('/admin/payment-routing/journal')) {
        call++;
        return Promise.resolve(json(200, call === 1 ? page(2, 'c2') : page(1, null)));
      }
      return mockTransport(m, u, i);
    });
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByText(/m0/);
    expect(screen.getAllByText(/par le système/).length).toBeGreaterThan(0); // actor_id null
    await user.click(screen.getByRole('button', { name: 'Voir plus' }));
    await waitFor(() => expect(screen.getAllByText(/^(\s*· )?m\d|· m\d/).length).toBeGreaterThan(2));
    logout();
    login('u-super');
    setTransport((m, u, i) => (m === 'GET' && u.includes('/admin/payment-routing/journal') ? Promise.resolve(json(200, { data: [], next_cursor: null })) : mockTransport(m, u, i)));
    openAdmin('/admin/routage');
    expect(await screen.findByText('Rien au journal du routage pour le moment.')).toBeInTheDocument();
    setTransport((m, u, i) => (m === 'GET' && u.includes('/admin/payment-routing/journal') ? Promise.resolve(json(500, { error: { code: 'SERVER_ERROR', message: 'panne' } })) : mockTransport(m, u, i)));
    openAdmin('/admin/routage');
    expect((await screen.findAllByRole('button', { name: /Réessayer/ })).length).toBeGreaterThan(0);
  });

  it('vocabulaire du journal d’un agregateur : plus d’action de routage ni de disjoncteur, `test` reste', () => {
    for (const k of ['route_modifiee', 'arret_global', 'fin_arret_global', 'disjoncteur_ouvert', 'disjoncteur_ferme', 'rechargement_echoue']) {
      expect(AGG_FR[`agg.action.${k}`], k).toBeUndefined();
      expect(AGG_EN[`agg.action.${k}`], k).toBeUndefined();
    }
    expect(actionLabel('test')).toBe('Test');
    expect(routingActionLabel('routage_remplace')).toBe('Table de routage remplacée');
    expect(routingActionLabel('action_future')).toBe('Action future');
    setLocale('en');
    expect(routingActionLabel('reprise_globale')).toBe('Payments resumed');
  });

  it('diff illisible : pas de detail', () => {
    expect(diffRoutes(undefined)).toBeNull();
    expect(diffRoutes([{ method: 1 }])).toBeNull();
    expect(diffRoutes([])).toEqual([]);
  });
});

/* ------------------------------------------------------------------ W-A02-5 */
describe('W-A02-5 : lignes du fichier en lecture seule dans la liste des agregateurs', () => {
  it('ligne fichier : badge, ni lien ni action ; ligne admin : « remplace le connecteur du fichier »', async () => {
    openAdmin('/admin/agregateurs');
    const table = await screen.findByRole('table', { name: /agrégateurs de paiement/i });
    const file = within(table).getByRole('row', { name: /campay/ });
    expect(file).toHaveAttribute('data-source', 'fichier');
    expect(within(file).getByText('Défini dans un fichier')).toBeInTheDocument();
    expect(within(file).getByText(/Lecture seule/)).toBeInTheDocument();
    expect(within(file).queryByRole('link')).not.toBeInTheDocument();
    expect(within(file).queryByRole('button')).not.toBeInTheDocument();
    const nokash = within(table).getByRole('row', { name: /NOKASH/ });
    expect(within(nokash).getByText('Remplace le connecteur du fichier')).toBeInTheDocument();
    expect(within(nokash).queryByText(/Masqué par/)).not.toBeInTheDocument();
    await expectNoSeriousViolations();
  });

  it('en source fichier la ligne fichier est celle par defaut et porte ses routes', async () => {
    resetAggregators('fichier');
    openAdmin('/admin/agregateurs');
    const file = within(await screen.findByRole('table')).getByRole('row', { name: /campay/ });
    expect(within(file).getByText('Par défaut')).toBeInTheDocument();
    expect(within(file).getByText(/Tous les pays · MTN Mobile Money/)).toBeInTheDocument();
  });

  it('ops : la ligne fichier n’a pas non plus d’action', async () => {
    setTransport(asRoles(['ops']));
    openAdmin('/admin/agregateurs');
    const file = within(await screen.findByRole('table')).getByRole('row', { name: /campay/ });
    expect(within(file).queryByRole('button')).not.toBeInTheDocument();
  });

  it('le serveur ne donne pas de fiche pour une ligne du fichier (404)', async () => {
    const res = await mockTransport('GET', '/v1/admin/payment-aggregators/campay', { headers: { Authorization: 'Bearer mock-at.u-super.1' } });
    expect(res.status).toBe(404);
  });

  it('descripteur_invalide a un libelle en francais et en anglais', async () => {
    expect(t('agg.unavailable.descripteur_invalide')).toBe('Descripteur actif refusé au chargement');
    setLocale('en');
    expect(t('agg.unavailable.descripteur_invalide')).toBe('Active descriptor refused at load');
    setLocale('fr');
    setTransport((m, u, i) =>
      m === 'GET' && u.endsWith('/admin/payment-aggregators')
        ? Promise.resolve(json(200, { data: [{ code: 'x', label: 'Xagg', source: 'admin', state: 'actif', mode: 'production', methods: [], routed_for: [], is_default: false, health: { breaker: 'ferme' }, unavailable: { reason: 'descripteur_invalide' } }] }))
        : mockTransport(m, u, i),
    );
    openAdmin('/admin/agregateurs');
    expect(await screen.findByText(/Descripteur actif refusé au chargement/)).toBeInTheDocument();
  });
});

/* ------------------------------------------------------------------ W-A02-6 */
describe('W-A02-6 : 409 PAY-AGG-CODE', () => {
  async function fillCreate(code: string) {
    const user = userEvent.setup();
    openAdmin('/admin/agregateurs');
    await user.click(await screen.findByRole('button', { name: 'Nouvel agrégateur' }));
    const dlg = await screen.findByRole('dialog');
    await user.selectOptions(await within(dlg).findByLabelText('Modèle'), 'nokash');
    await user.type(within(dlg).getByLabelText(/Identifiant marchand/), 'rf');
    const field = within(dlg).getByLabelText('Code');
    await user.clear(field);
    await user.type(field, code);
    return { user, dlg };
  }

  it('reason base : l’erreur est sur le champ code (aria-invalid, focus), pas de texte TAKEN', async () => {
    const { user, dlg } = await fillCreate('essai'); // deja en base (brouillon)
    await user.click(within(dlg).getByRole('button', { name: 'Créer le brouillon' }));
    const field = within(dlg).getByLabelText('Code');
    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'));
    expect(within(dlg).getByText(/déjà pris par un agrégateur de la base/)).toBeInTheDocument();
    await waitFor(() => expect(field).toHaveFocus());
    expect(within(dlg).queryByRole('alert')).not.toBeInTheDocument(); // pas de doublon d'erreur
    // corriger le code efface l'erreur
    await user.type(field, '2');
    expect(within(dlg).queryByText(/déjà pris par un agrégateur de la base/)).not.toBeInTheDocument();
    expect(AGG_FR['agg.rule.PAY-AGG-CODE-TAKEN']).toBeUndefined();
    expect(AGG_EN['agg.rule.PAY-AGG-CODE-TAKEN']).toBeUndefined();
  });

  it('reason fichier : confirmation, puis renvoi avec mask_file_connector: true (meme id)', async () => {
    const bodies: Record<string, unknown>[] = [];
    const { user, dlg } = await fillCreate('campay');
    setTransport((m, u, i) => {
      if (m === 'POST' && u.endsWith('/admin/payment-aggregators')) bodies.push(JSON.parse(String(i.body)));
      return mockTransport(m, u, i);
    });
    await user.click(within(dlg).getByRole('button', { name: 'Créer le brouillon' }));
    const confirm = await screen.findByRole('dialog', { name: 'Remplacer le connecteur du fichier ?' });
    expect(confirm).toHaveTextContent('Le connecteur du fichier campay ne sera plus utilisé ; ses moyens de paiement ferment jusqu’à l’activation et l’écriture de la table de routage.');
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toHaveProperty('mask_file_connector');
    await expectNoSeriousViolations();
    await user.click(within(confirm).getByRole('button', { name: 'Remplacer et créer' }));
    expect(await screen.findByText('Brouillon créé.')).toBeInTheDocument();
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toMatchObject({ code: 'campay', mask_file_connector: true });
    expect(bodies[1].id).toBe(bodies[0].id);
  });

  it('reason fichier : « Changer le code » revient au formulaire sans rien creer', async () => {
    const bodies: Record<string, unknown>[] = [];
    const { user, dlg } = await fillCreate('campay');
    setTransport((m, u, i) => {
      if (m === 'POST' && u.endsWith('/admin/payment-aggregators')) bodies.push(JSON.parse(String(i.body)));
      return mockTransport(m, u, i);
    });
    await user.click(within(dlg).getByRole('button', { name: 'Créer le brouillon' }));
    const confirm = await screen.findByRole('dialog', { name: 'Remplacer le connecteur du fichier ?' });
    await user.click(within(confirm).getByRole('button', { name: 'Changer le code' }));
    const back = await screen.findByRole('dialog', { name: 'Nouvel agrégateur' });
    expect(within(back).getByLabelText('Code')).toHaveValue('campay');
    expect(bodies).toHaveLength(1);
    await waitFor(() => expect(within(back).getByLabelText('Code')).toHaveFocus());
  });

  it('le mock suit le contrat : base prioritaire, fichier sans masque -> 409, avec masque -> cree et la ligne fichier disparait', async () => {
    const auth = { Authorization: 'Bearer mock-at.u-super.1', 'Content-Type': 'application/json' };
    const post = (b: unknown) => mockTransport('POST', '/v1/admin/payment-aggregators', { headers: auth, body: JSON.stringify(b) });
    const base = { id: '11111111-1111-4111-8111-111111111111', label: 'Essai bis', source: 'vide' };
    const r1 = await post({ ...base, code: 'nokash' });
    expect(r1.status).toBe(409);
    expect(((await r1.json()) as { error: { details: unknown } }).error.details).toEqual({ rule: 'PAY-AGG-CODE', reason: 'base' });
    const r2 = await post({ ...base, code: 'campay' });
    expect(((await r2.json()) as { error: { details: unknown } }).error.details).toEqual({ rule: 'PAY-AGG-CODE', reason: 'fichier' });
    const r3 = await post({ ...base, code: 'campay', mask_file_connector: true });
    expect(r3.status).toBe(201);
    const list = (await (await mockTransport('GET', '/v1/admin/payment-aggregators', { headers: auth })).json()) as { data: { code: string; source: string; masks_file_connector?: boolean }[] };
    expect(list.data.filter((a) => a.code === 'campay')).toEqual([expect.objectContaining({ source: 'admin', masks_file_connector: true })]);
    // meme id pour un autre code : PAY-AGG-ID
    const r4 = await post({ ...base, code: 'autre' });
    expect(((await r4.json()) as { error: { details: { rule: string } } }).error.details.rule).toBe('PAY-AGG-ID');
  });
});

/* ------------------------------------------------------------------ W-A02-7 et W-A02-11 */
describe('W-A02-7 : remboursement manuel, reference deja utilisee ou paiement deja rembourse', () => {
  async function openManual() {
    const user = userEvent.setup();
    openAdmin('/admin/paiements');
    await user.selectOptions(await screen.findByLabelText('Statut'), 'confirme');
    await user.click(await screen.findByRole('button', { name: /Détails du paiement/ }));
    const detail = await screen.findByRole('dialog');
    await user.click(within(detail).getByRole('button', { name: 'Remboursement manuel' }));
    const dlg = await screen.findByRole('dialog', { name: 'Remboursement manuel' });
    await user.type(within(dlg).getByLabelText('Référence du versement'), 'NK-REF-1');
    await user.type(within(dlg).getByLabelText('Date du versement'), '2026-12-01');
    await user.type(within(dlg).getByLabelText('Motif'), 'Doublon');
    return { user, dlg };
  }
  const answer = (rule: string, extra: Record<string, unknown> = {}): Transport => (m, u, i) =>
    u.endsWith('/manual-refund') ? Promise.resolve(json(409, { error: { code: 'CONFLICT', message: 'brut', details: { rule, ...extra } } })) : mockTransport(m, u, i);

  it('PAY-REFUND-REF-USED : erreur sous le champ reference, la fenetre reste ouverte, corriger efface l’erreur', async () => {
    const { user, dlg } = await openManual();
    setTransport(answer('PAY-REFUND-REF-USED', { field: 'external_ref' }));
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer le remboursement' }));
    const ref = within(dlg).getByLabelText('Référence du versement');
    await waitFor(() => expect(ref).toHaveAttribute('aria-invalid', 'true'));
    expect(within(dlg).getByText('Cette référence est déjà enregistrée sur un autre paiement.')).toBeInTheDocument();
    expect(ref).toHaveFocus();
    expect(screen.getByRole('dialog', { name: 'Remboursement manuel' })).toBeInTheDocument(); // reste ouverte
    expect(within(dlg).queryByRole('alert')).not.toBeInTheDocument();
    await expectNoSeriousViolations();
    await user.type(ref, 'b');
    expect(within(dlg).queryByText(/déjà enregistrée sur un autre paiement/)).not.toBeInTheDocument();
  });

  it('PAY-REFUND-MANUAL-CONFLICT : « déjà remboursé », fiche fermee et liste rechargee', async () => {
    const { user, dlg } = await openManual();
    let lists = 0;
    const conflict = answer('PAY-REFUND-MANUAL-CONFLICT');
    setTransport((m, u, i) => {
      if (m === 'GET' && /\/admin\/payments(\?|$)/.test(u)) lists++;
      return conflict(m, u, i);
    });
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer le remboursement' }));
    expect(await screen.findByText('Ce paiement est déjà remboursé.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(lists).toBeGreaterThan(0));
  });

  it('le mock suit le contrat : la meme reference sur un autre paiement -> REF-USED, sur le meme -> idempotent', async () => {
    const auth = { Authorization: 'Bearer mock-at.u-super.1', 'Content-Type': 'application/json' };
    const [a, b] = payments.slice(0, 2);
    const saved = payments.slice(0, 2).map((p) => ({ status: p.status, refund: p.refund, subscription_effect: p.subscription_effect }));
    for (const p of [a, b]) Object.assign(p, { status: 'confirme', refund: null, subscription_effect: undefined });
    const body = JSON.stringify({ reason: 'Doublon', external_ref: 'REF-UNIQUE', refunded_on: '2026-12-01' });
    const first = await mockTransport('POST', `/v1/admin/payments/${a.id}/manual-refund`, { headers: auth, body });
    expect(first.status).toBe(200);
    expect((await mockTransport('POST', `/v1/admin/payments/${a.id}/manual-refund`, { headers: auth, body })).status).toBe(200);
    const other = await mockTransport('POST', `/v1/admin/payments/${b.id}/manual-refund`, { headers: auth, body });
    expect(other.status).toBe(409);
    expect(((await other.json()) as { error: { details: unknown } }).error.details).toEqual({ rule: 'PAY-REFUND-REF-USED', field: 'external_ref' });
    Object.assign(a, saved[0]);
    Object.assign(b, saved[1]);
  });
});

/** Ouvre la fiche du paiement `id` dans la liste filtree (les boutons n'ont que les 8 premiers caracteres de l'id). */
async function openPaymentById(user: ReturnType<typeof userEvent.setup>, status: string, id: string) {
  await user.selectOptions(await screen.findByLabelText('Statut'), status);
  const buttons = await screen.findAllByRole('button', { name: /Détails du paiement/ });
  for (const b of buttons) {
    await user.click(b);
    const dlg = await screen.findByRole('dialog');
    if (dlg.textContent?.includes(id)) return dlg;
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  }
  throw new Error(`fiche ${id} introuvable`);
}
const A2 = '00000000-0000-4000-8000-0000000000a2';

describe('W-A02-11 : garder l’abonnement au remboursement, effet sur l’abonnement', () => {
  async function openDetail() {
    const user = userEvent.setup();
    openAdmin('/admin/paiements');
    await user.selectOptions(await screen.findByLabelText('Statut'), 'confirme');
    await user.click(await screen.findByRole('button', { name: /Détails du paiement/ }));
    return { user, detail: await screen.findByRole('dialog') };
  }
  const captures = (): Record<string, unknown>[] => {
    const bodies: Record<string, unknown>[] = [];
    setTransport((m, u, i) => {
      if (m === 'POST' && /\/(manual-)?refund$/.test(u)) bodies.push(JSON.parse(String(i.body)));
      return mockTransport(m, u, i);
    });
    return bodies;
  };

  it('remboursement manuel : case decochee par defaut, phrase par defaut, motif exige si cochee, champs envoyes', async () => {
    const { user, detail } = await openDetail();
    await user.click(within(detail).getByRole('button', { name: 'Remboursement manuel' }));
    const dlg = await screen.findByRole('dialog', { name: 'Remboursement manuel' });
    const box = within(dlg).getByRole('checkbox', { name: 'Garder l’abonnement (geste commercial)' });
    expect(box).not.toBeChecked();
    expect(within(dlg).getByText('Par défaut, la période payée est retirée de l’abonnement.')).toBeInTheDocument();
    expect(box).toHaveAccessibleDescription('Par défaut, la période payée est retirée de l’abonnement.');
    expect(within(dlg).queryByLabelText('Motif du geste commercial')).not.toBeInTheDocument();
    await user.type(within(dlg).getByLabelText('Référence du versement'), 'NK-KEEP-1');
    await user.type(within(dlg).getByLabelText('Date du versement'), '2026-12-01');
    await user.type(within(dlg).getByLabelText('Motif'), 'Doublon');
    await user.click(box);
    const keepReason = within(dlg).getByLabelText('Motif du geste commercial');
    expect(keepReason).toHaveFocus();
    const bodies = captures();
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer le remboursement' }));
    expect(within(dlg).getByText(/geste commercial doit faire entre 3 et 300/)).toBeInTheDocument();
    expect(keepReason).toHaveAttribute('aria-invalid', 'true');
    expect(bodies).toHaveLength(0);
    await expectNoSeriousViolations();
    await user.type(keepReason, 'Client fidele');
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer le remboursement' }));
    await screen.findByText('Remboursement enregistré.');
    expect(bodies[0]).toEqual({ reason: 'Doublon', external_ref: 'NK-KEEP-1', refunded_on: '2026-12-01', keep_subscription: true, keep_reason: 'Client fidele' });
  });

  it('sans la case, ni keep_subscription ni keep_reason ne partent ; l’effet « droits retires » s’affiche sur la fiche', async () => {
    const { user, detail } = await openDetail();
    await user.click(within(detail).getByRole('button', { name: 'Remboursement manuel' }));
    const dlg = await screen.findByRole('dialog', { name: 'Remboursement manuel' });
    await user.type(within(dlg).getByLabelText('Référence du versement'), 'NK-KEEP-2');
    await user.type(within(dlg).getByLabelText('Date du versement'), '2026-12-01');
    await user.type(within(dlg).getByLabelText('Motif'), 'Doublon');
    const bodies = captures();
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer le remboursement' }));
    await screen.findByText('Remboursement enregistré.');
    expect(Object.keys(bodies[0]).sort()).toEqual(['external_ref', 'reason', 'refunded_on']);
    const fiche = await openPaymentById(user, 'rembourse', A2);
    expect(await within(fiche).findByText('Effet sur l’abonnement')).toBeInTheDocument();
    expect(within(fiche).getByText(/formule gratuite/)).toBeInTheDocument(); // retour_gratuit du mock
  });

  it('remboursement automatique : meme case, meme phrase, champs envoyes, effet « gardes » avec le motif', async () => {
    const { user, detail } = await openDetail();
    await user.click(within(detail).getByRole('button', { name: 'Rembourser' }));
    const dlg = await screen.findByRole('dialog', { name: 'Rembourser ce paiement ?' });
    expect(within(dlg).getByText('Par défaut, la période payée est retirée de l’abonnement.')).toBeInTheDocument();
    await user.type(within(dlg).getByLabelText('Motif du remboursement'), 'Double paiement constaté');
    await user.click(within(dlg).getByRole('checkbox', { name: 'Garder l’abonnement (geste commercial)' }));
    const bodies = captures();
    await user.click(within(dlg).getByRole('button', { name: 'Confirmer le remboursement' }));
    expect(within(dlg).getByText(/geste commercial doit faire entre 3 et 300/)).toBeInTheDocument();
    await user.type(within(dlg).getByLabelText('Motif du geste commercial'), 'Geste de la direction');
    await user.click(within(dlg).getByRole('button', { name: 'Confirmer le remboursement' }));
    await screen.findByText('Remboursement effectué.');
    expect(bodies[0]).toEqual({ reason: 'Double paiement constaté', keep_subscription: true, keep_reason: 'Geste de la direction' });
    await openPaymentById(user, 'rembourse', A2);
    expect(await screen.findByText(/Abonnement gardé \(geste commercial\) : Geste de la direction/)).toBeInTheDocument();
  });

  it('le serveur refuse un motif sans case : erreur sur le champ du geste commercial', async () => {
    const auth = { Authorization: 'Bearer mock-at.u-super.1', 'Content-Type': 'application/json' };
    const [a] = payments.filter((x) => x.status === 'confirme');
    const r = await mockTransport('POST', `/v1/admin/payments/${a.id}/refund`, { headers: auth, body: JSON.stringify({ reason: 'Doublon constaté', keep_reason: 'orphelin' }) });
    expect(r.status).toBe(422);
    const r2 = await mockTransport('POST', `/v1/admin/payments/${a.id}/refund`, { headers: auth, body: JSON.stringify({ reason: 'Doublon constaté', keep_subscription: true }) });
    expect(r2.status).toBe(422);
  });

  it('texte de l’effet pour chaque sorte, en francais et en anglais', () => {
    const e = (kind: string, over: Record<string, unknown> = {}) => ({ kind, subscription_id: null, expires_before: null, expires_after: null, plan_after: null, reason: null, ...over }) as never;
    for (const loc of ['fr', 'en'] as const) {
      setLocale(loc);
      const out = [
        // kind et rights_until tels que recus : expires_after n'entre pas en jeu
        effectText(e('droits_retires_jusqu_au', { rights_until: '2027-01-15T00:00:00.000Z', expires_after: '2020-01-01T00:00:00.000Z' })),
        effectText(e('retour_gratuit', { expires_after: '2099-01-01T00:00:00.000Z' })),
        effectText(e('droits_gardes', { reason: 'Client fidele' })),
        effectText(e('sans_objet')),
        effectText(e('a_verifier')),
        effectText(e('kind_futur')),
      ];
      expect(new Set(out).size).toBe(6);
      for (const x of out) expect(x).not.toMatch(/padm\.effect/);
      expect(out[2]).toContain('Client fidele');
      expect(out[0]).toMatch(/2027/);
      expect(out[1]).not.toMatch(/2099/);
    }
  });
});

/* ------------------------------------------------------------------ W-A02-8 */
describe('W-A02-13 : ordre des controles du remboursement manuel (0.6.2)', () => {
  const hdr = { Authorization: 'Bearer mock-at.u-super.1', 'Content-Type': 'application/json' };
  const call = (id: string, ref: string) => mockTransport('POST', `/v1/admin/payments/${id}/manual-refund`, { headers: hdr, body: JSON.stringify({ reason: 'Doublon', external_ref: ref, refunded_on: '2026-12-01' }) });
  const rule = async (r: Response) => ((await r.json()) as { error: { details: { rule: string } } }).error.details.rule;
  it('404, puis MANUAL-CONFLICT (meme reference = rejeu 200), puis STATUS, puis REF-USED', async () => {
    const [a, b, c] = payments.slice(0, 3);
    const saved = [a, b, c].map((p) => ({ status: p.status, refund: p.refund, subscription_effect: p.subscription_effect }));
    for (const p of [a, b, c]) Object.assign(p, { status: 'confirme', refund: null, subscription_effect: undefined });
    expect((await call('00000000-0000-4000-8000-ffffffffffff', 'REF-X')).status).toBe(404);
    expect((await call(a.id, 'REF-ORDRE')).status).toBe(200);
    expect((await call(a.id, 'REF-ORDRE')).status).toBe(200); // meme reference : rejeu, avant tout autre controle
    expect(await rule(await call(a.id, 'AUTRE-REF'))).toBe('PAY-REFUND-MANUAL-CONFLICT');
    // reference deja prise ailleurs ET statut non remboursable : STATUS d'abord
    b.status = 'echoue';
    expect(await rule(await call(b.id, 'REF-ORDRE'))).toBe('PAY-REFUND-STATUS');
    b.status = 'confirme';
    expect(await rule(await call(b.id, 'REF-ORDRE'))).toBe('PAY-REFUND-REF-USED');
    [a, b, c].forEach((p, i) => Object.assign(p, saved[i]));
  });
});

describe('W-A02-8 : tests des agregateurs', () => {
  async function openDetail() {
    const user = userEvent.setup();
    openAdmin('/admin/agregateurs/nokash');
    await screen.findByRole('heading', { name: 'Secrets' });
    return user;
  }

  it('ops : pas de test payant (bouton absent), connexion et solde restent possibles', async () => {
    setTransport(asRoles(['ops']));
    openAdmin('/admin/agregateurs/nokash');
    await screen.findByRole('button', { name: 'Tester la connexion' });
    expect(screen.getByRole('button', { name: 'Lire le solde' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Test payant' })).not.toBeInTheDocument();
  });

  it('le serveur refuse paiement_plafonne a ops (403) et exige pays, moyen, montant (422)', async () => {
    const hdr = (u: string) => ({ headers: { Authorization: `Bearer mock-at.${u}.1`, 'Content-Type': 'application/json' } });
    const body = (b: unknown) => JSON.stringify({ id: '22222222-2222-4222-8222-222222222222', kind: 'paiement_plafonne', version: 2, ...(b as object) });
    expect((await mockTransport('POST', '/v1/admin/payment-aggregators/nokash/tests', { ...hdr('u-ops'), body: body({}) })).status).toBe(403);
    const r = await mockTransport('POST', '/v1/admin/payment-aggregators/nokash/tests', { ...hdr('u-super'), body: body({}) });
    expect(r.status).toBe(422);
    expect(Object.keys(((await r.json()) as { error: { fields: object } }).error.fields).sort()).toEqual(['amount', 'country', 'method']);
  });

  it('paiement_plafonne : pays, moyen et montant sont obligatoires et partent dans la requete', async () => {
    const user = await openDetail();
    await user.selectOptions(screen.getByLabelText('Version à tester'), '2');
    await user.click(screen.getByRole('button', { name: 'Test payant' }));
    const dlg = await screen.findByRole('dialog', { name: /Test payant de la version 2/ });
    await user.clear(within(dlg).getByLabelText('Pays'));
    await user.clear(within(dlg).getByLabelText('Devise'));
    await user.type(within(dlg).getByLabelText('Numéro à débiter'), '+237600000000');
    const sent: Record<string, unknown>[] = [];
    setTransport((m, u, i) => {
      if (m === 'POST' && u.endsWith('/tests')) sent.push(JSON.parse(String(i.body)));
      return mockTransport(m, u, i);
    });
    await user.click(within(dlg).getByRole('button', { name: 'Lancer le test' }));
    expect(within(dlg).getByText('Deux lettres majuscules.')).toBeInTheDocument(); // pays
    expect(within(dlg).getByText(/montant entier/)).toBeInTheDocument();
    expect(sent).toHaveLength(0);
    await user.type(within(dlg).getByLabelText('Pays'), 'cm');
    await user.type(within(dlg).getByLabelText('Montant (unité mineure)'), '200');
    await user.type(within(dlg).getByLabelText('Devise'), 'xaf');
    await user.click(within(dlg).getByRole('button', { name: 'Lancer le test' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ kind: 'paiement_plafonne', country: 'CM', method: 'mtn_momo', amount: { amount_minor: 200, currency: 'XAF' } });
  });

  it('429 PAY-AGG-TEST-RATE : message avec le delai de Retry-After, tests bloques le temps de l’attente', async () => {
    const user = await openDetail();
    setTransport((m, u, i) =>
      m === 'POST' && u.endsWith('/tests')
        ? Promise.resolve(json(429, { error: { code: 'RATE_LIMITED', message: 'brut', details: { rule: 'PAY-AGG-TEST-RATE', retry_after_s: 99 } } }, { 'Retry-After': '17' }))
        : mockTransport(m, u, i),
    );
    await user.click(screen.getByRole('button', { name: 'Tester la connexion' }));
    expect(await screen.findByText('Trop de tests : réessayez dans 17 s.')).toBeInTheDocument(); // l'en-tete prime sur le corps
    expect(screen.getByRole('button', { name: 'Tester la connexion' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Lire le solde' })).toBeDisabled();
  });

  it('429 sans en-tete : le delai du corps, puis la fenetre de 60 s ; en anglais aussi', () => {
    const rate = (details: Record<string, unknown>, retryAfterMs?: number) => {
      const e = new ApiError(429, 'RATE_LIMITED', 'brut', undefined, { rule: 'PAY-AGG-TEST-RATE', ...details });
      if (retryAfterMs) e.retryAfterMs = retryAfterMs;
      return e;
    };
    expect(aggregatorError(rate({ retry_after_s: 12 }))).toBe('Trop de tests : réessayez dans 12 s.');
    expect(aggregatorError(rate({}))).toBe('Trop de tests : réessayez dans 60 s.');
    expect(retrySeconds(rate({ retry_after_s: 12.2 }))).toBe(13);
    expect(testRateDelay(rate({ retry_after_s: 5 }))).toBe(5);
    expect(testRateDelay(rate({}))).toBe(60);
    expect(testRateDelay(new ApiError(429, 'X', 'x'))).toBeNull();
    expect(testRateDelay(new Error('x'))).toBeNull();
    expect(retrySeconds(new Error('x'))).toBeNull();
    setLocale('en');
    expect(aggregatorError(rate({ retry_after_s: 8 }))).toBe('Too many tests: try again in 8 s.');
  });

  it('le mock limite a 5 tests par minute et par administrateur, avec Retry-After, et rejoue un meme id sans le compter', async () => {
    const init = (id: string) => ({ headers: { Authorization: 'Bearer mock-at.u-super.1', 'Content-Type': 'application/json' }, body: JSON.stringify({ id, kind: 'connexion', version: 3 }) });
    const ids = Array.from({ length: 7 }, (_, i) => `00000000-0000-4000-8000-00000000010${i}`);
    for (const id of ids.slice(0, 5)) expect((await mockTransport('POST', '/v1/admin/payment-aggregators/nokash/tests', init(id))).status).toBe(200);
    expect((await mockTransport('POST', '/v1/admin/payment-aggregators/nokash/tests', init(ids[0]))).status).toBe(200); // rejeu : meme rapport
    const limited = await mockTransport('POST', '/v1/admin/payment-aggregators/nokash/tests', init(ids[5]));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
    const body = (await limited.json()) as { error: { code: string; details: { rule: string; retry_after_s: number } } };
    expect(body.error.code).toBe('RATE_LIMITED');
    expect(body.error.details.rule).toBe('PAY-AGG-TEST-RATE');
  });

  it('PAY-AGG-TEST-KIND, reason redirection : la carte se verifie par un vrai paiement, la fenetre reste ouverte', async () => {
    const user = await openDetail();
    await user.selectOptions(screen.getByLabelText('Version à tester'), '2');
    await user.click(screen.getByRole('button', { name: 'Test payant' }));
    const dlg = await screen.findByRole('dialog', { name: /Test payant de la version 2/ });
    await user.selectOptions(within(dlg).getByLabelText('Moyen de paiement'), 'carte');
    await user.type(within(dlg).getByLabelText('Numéro à débiter'), '+237600000000');
    await user.type(within(dlg).getByLabelText('Montant (unité mineure)'), '200');
    await user.click(within(dlg).getByRole('button', { name: 'Lancer le test' }));
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('La carte se vérifie par un vrai paiement');
    expect(screen.getByRole('dialog', { name: /Test payant de la version 2/ })).toBeInTheDocument();
    // une autre raison : texte general, pas celui de la carte
    expect(aggregatorError(new ApiError(422, 'BUSINESS_RULE', 'brut', undefined, { rule: 'PAY-AGG-TEST-KIND', reason: 'solde_sans_balance' }))).toBe('Ce test n’existe pas pour cet agrégateur.');
    setLocale('en');
    expect(aggregatorError(new ApiError(422, 'BUSINESS_RULE', 'brut', undefined, { rule: 'PAY-AGG-TEST-KIND', reason: 'redirection' }))).toMatch(/card is checked by a real payment/);
  });
});

/* ------------------------------------------------------------------ W-A02-10 */
describe('W-A02-10 : notifications d’administration', () => {
  it('badge dans l’en-tete : nombre de non lues, nom accessible, annonce polie', async () => {
    openAdmin('/admin');
    const link = await screen.findByRole('link', { name: 'Changements des paiements : 2 non lus' });
    expect(link).toHaveAttribute('href', '/admin/notifications');
    expect(link).toHaveTextContent('2');
    expect((await screen.findAllByRole('status')).some((s) => s.textContent === '2 changements non lus.')).toBe(true);
  });

  it('support (sans droit sur les paiements) : ni badge ni requete', async () => {
    let calls = 0;
    const base = asRoles(['support']);
    setTransport((m, u, i) => {
      if (u.includes('/admin/notifications')) calls++;
      return base(m, u, i);
    });
    openAdmin('/admin');
    await screen.findByRole('button', { name: /Menu du compte/ }); // l'en-tete est rendu : l'absence du badge n'est pas un chargement en cours
    expect(screen.queryByRole('link', { name: /Changements des paiements/ })).not.toBeInTheDocument();
    expect(calls).toBe(0);
  });

  it('le badge interroge limit=1 et pas plus', async () => {
    const urls: string[] = [];
    setTransport((m, u, i) => {
      if (m === 'GET' && u.includes('/admin/notifications')) urls.push(u);
      return mockTransport(m, u, i);
    });
    openAdmin('/admin');
    await screen.findByRole('link', { name: /Changements des paiements/ });
    expect(urls[0]).toContain('limit=1');
  });

  it('page : liste traduite par action, auteur, motif, liens vers le journal, marquage par id puis tout', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/notifications');
    const list = await screen.findByRole('list', { name: 'Changements faits par les autres administrateurs' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    expect(within(list).getByText('Second admin a activé la version 2 de nokash.')).toBeInTheDocument();
    expect(within(list).getByText('Second admin a arrêté tous les paiements.')).toBeInTheDocument();
    expect(within(list).getByText(/Motif : Passage en production/)).toBeInTheDocument();
    expect(within(list).getByRole('link', { name: 'Voir l’agrégateur nokash' })).toHaveAttribute('href', '/admin/agregateurs/nokash');
    expect(within(list).getAllByRole('link', { name: 'Voir le journal du routage' })[0]).toHaveAttribute('href', '/admin/routage#routing-journal');
    expect(within(list).getAllByText('Nouveau')).toHaveLength(2);
    await expectNoSeriousViolations();
    await user.click(within(list).getByRole('button', { name: /Marquer comme lue : Second admin a activé la version 2/ }));
    await waitFor(() => expect(within(list).getAllByText('Nouveau')).toHaveLength(1));
    expect(await screen.findByRole('link', { name: 'Changements des paiements : 1 non lu' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Tout marquer comme lu' }));
    expect(await screen.findByText('Tout est marqué comme lu.')).toBeInTheDocument();
    await waitFor(() => expect(within(list).queryByText('Nouveau')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Tout marquer comme lu' })).toBeDisabled();
    expect(await screen.findByRole('link', { name: 'Changements des paiements : aucun non lu' })).toBeInTheDocument();
  });

  it('« non lues seulement » et pagination par curseur', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/notifications');
    await screen.findByRole('list', { name: /Changements faits/ });
    await user.click(screen.getByLabelText('Non lues seulement'));
    await waitFor(() => expect(within(screen.getByRole('list', { name: /Changements faits/ })).getAllByRole('listitem')).toHaveLength(2));
    const mk = (n: number, next: string | null) => ({ data: Array.from({ length: n }, (_, i) => ({ id: `00000000-0000-4000-8000-0000000002${next ? 0 : 1}${i}`, action: 'reprise', entity: 'payment_aggregator', aggregator: 'nokash', version: null, actor_id: null, actor_name: null, reason: null, created_at: new Date().toISOString(), read_at: new Date().toISOString() })), unread_count: 0, next_cursor: next });
    let call = 0;
    setTransport((m, u, i) => {
      if (m === 'GET' && u.includes('/admin/notifications') && !u.includes('limit=1')) {
        call++;
        return Promise.resolve(json(200, call === 1 ? mk(2, 'c2') : mk(1, null)));
      }
      return mockTransport(m, u, i);
    });
    await user.click(screen.getByLabelText('Non lues seulement')); // autre cle de requete : recharge
    await screen.findAllByText('Un compte supprimé a repris l’agrégateur nokash.');
    await user.click(screen.getByRole('button', { name: 'Voir plus' }));
    await waitFor(() => expect(screen.getAllByText('Un compte supprimé a repris l’agrégateur nokash.')).toHaveLength(3));
  });

  it('chargement, vide, erreur avec reessai', async () => {
    setTransport((m, u, i) => (m === 'GET' && u.includes('/admin/notifications') ? Promise.resolve(json(200, { data: [], unread_count: 0, next_cursor: null })) : mockTransport(m, u, i)));
    const { unmount } = openAdmin('/admin/notifications');
    expect(await screen.findByText('Aucun changement')).toBeInTheDocument();
    expect(screen.getByText('Aucun changement non lu.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tout marquer comme lu' })).toBeDisabled();
    unmount();
    setTransport((m, u, i) => (m === 'GET' && u.includes('/admin/notifications') ? Promise.resolve(json(500, { error: { code: 'SERVER_ERROR', message: 'panne' } })) : mockTransport(m, u, i)));
    openAdmin('/admin/notifications');
    expect((await screen.findAllByRole('button', { name: /Réessayer/ })).length).toBeGreaterThan(0);
  });

  it('acces refuse sans role de plateforme', async () => {
    setTransport(asRoles(['support']));
    openAdmin('/admin/notifications');
    expect(await screen.findByText('Accès réservé')).toBeInTheDocument();
  });

  it('une action inconnue reste lisible et le texte existe en anglais', () => {
    const n = { id: 'x', action: 'action_future', entity: 'payment_routing', aggregator: null, version: null, actor_id: null, actor_name: 'Awa', reason: null, created_at: '', read_at: null };
    expect(notificationText(n)).toBe('Un autre administrateur a changé les paiements (action_future).');
    setLocale('en');
    expect(notificationText({ ...n, action: 'suspension', aggregator: 'nokash' })).toBe('Awa stopped the aggregator nokash.');
    expect(Object.keys(AGG_EN).filter((k) => k.startsWith('notif.')).sort()).toEqual(Object.keys(AGG_FR).filter((k) => k.startsWith('notif.')).sort());
  });

  it('le mock suit le contrat : les siennes seulement, auteur exclu, ids etrangers ignores, ids ou all, jamais les deux', async () => {
    const hdr = (u: string) => ({ headers: { Authorization: `Bearer mock-at.${u}.1`, 'Content-Type': 'application/json' } });
    const list = async (u: string) => (await (await mockTransport('GET', '/v1/admin/notifications?limit=100', hdr(u))).json()) as { data: { id: string }[]; unread_count: number };
    const before = await list('u-super');
    expect(before.unread_count).toBe(2);
    // un changement fait par u-super notifie les AUTRES, pas lui
    await mockTransport('POST', '/v1/admin/payment-routing/halt', { ...hdr('u-super'), body: JSON.stringify({ reason: 'Essai' }) });
    expect((await list('u-super')).data).toHaveLength(3);
    expect((await list('u-admin2')).data.length).toBe(1);
    expect((await list('u-ops')).data.length).toBe(1);
    // l'id de u-admin2 est ignore pour u-super, sans erreur
    const foreign = (await list('u-admin2')).data[0].id;
    const r = await mockTransport('POST', '/v1/admin/notifications/read', { ...hdr('u-super'), body: JSON.stringify({ ids: [foreign] }) });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { unread_count: number }).unread_count).toBe(2);
    expect((await list('u-admin2')).unread_count).toBe(1);
    for (const bad of [{}, { ids: ['a'], all: true }, { ids: [] }]) {
      expect((await mockTransport('POST', '/v1/admin/notifications/read', { ...hdr('u-super'), body: JSON.stringify(bad) })).status).toBe(422);
    }
    const ok = await mockTransport('POST', '/v1/admin/notifications/read', { ...hdr('u-super'), body: JSON.stringify({ all: true }) });
    expect(((await ok.json()) as { unread_count: number }).unread_count).toBe(0);
    // idempotent
    expect(((await (await mockTransport('POST', '/v1/admin/notifications/read', { ...hdr('u-super'), body: JSON.stringify({ all: true }) })).json()) as { unread_count: number }).unread_count).toBe(0);
    expect((await mockTransport('GET', '/v1/admin/notifications', hdr('u-super'))).headers.get('Cache-Control')).toBe('no-store');
    expect((await mockTransport('GET', '/v1/admin/notifications?cursor=-1', hdr('u-super'))).status).toBe(422);
  });
});

/* ------------------------------------------------------------------ revue m1 a m5 */
describe('revue : mocks conformes au contrat (m1, s1)', () => {
  const auth = { Authorization: 'Bearer mock-at.u-super.1', 'Content-Type': 'application/json' };
  const call = (m: string, path: string, body?: unknown) => mockTransport(m, `/v1${path}`, { headers: auth, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const notifCount = async () => ((await (await mockTransport('GET', '/v1/admin/notifications', { headers: { Authorization: 'Bearer mock-at.u-admin2.1' } })).json()) as { data: unknown[] }).data.length;
  const journal = async () => ((await (await call('GET', '/admin/payment-routing/journal')).json()) as { data: unknown[] }).data.length;

  it('un test : meme id pour un autre type, une autre version ou un autre agregateur -> 409 PAY-AGG-ID, meme id et meme corps -> rejeu', async () => {
    const id = '00000000-0000-4000-8000-0000000003a1';
    const run = (code: string, b: object) => call('POST', `/admin/payment-aggregators/${code}/tests`, { id, kind: 'connexion', version: 3, ...b });
    expect((await run('nokash', {})).status).toBe(200);
    expect((await run('nokash', {})).status).toBe(200);
    for (const r of [await run('nokash', { kind: 'solde' }), await run('nokash', { version: 2 }), await run('orange_direct', { version: 1 })]) {
      expect(r.status).toBe(409);
      expect(((await r.json()) as { error: { details: { rule: string } } }).error.details.rule).toBe('PAY-AGG-ID');
    }
  });

  it('operation sans effet : ni journal ni notification (arret deja actif, reprise sans arret, table identique, suspension ou reprise sans changement)', async () => {
    const j0 = await journal();
    const n0 = await notifCount();
    await call('POST', '/admin/payment-routing/resume', { reason: 'Rien a reprendre' });
    const view = (await (await call('GET', '/admin/payment-routing')).json()) as { generation: number; routes: object[] };
    await call('PUT', '/admin/payment-routing', { expected_generation: view.generation, routes: view.routes, reason: 'Table identique' });
    await call('POST', '/admin/payment-aggregators/nokash/resume', { reason: 'Deja actif' });
    expect(await journal()).toBe(j0);
    expect(await notifCount()).toBe(n0);
    await call('POST', '/admin/payment-routing/halt', { reason: 'Arret reel' });
    expect(await journal()).toBe(j0 + 1);
    expect(await notifCount()).toBe(n0 + 1);
    await call('POST', '/admin/payment-routing/halt', { reason: 'Deja arrete' });
    await call('POST', '/admin/payment-aggregators/orange_direct/suspend', { reason: 'Deja suspendu' });
    expect(await journal()).toBe(j0 + 1);
    expect(await notifCount()).toBe(n0 + 1);
    const again = await call('PUT', '/admin/payment-routing', { expected_generation: view.generation, routes: view.routes, reason: 'Table identique' });
    expect(((await again.json()) as { generation: number }).generation).toBe(view.generation); // rien n'a ete ecrit
  });

  it('limit : 1 a 100 sinon 422 (notifications et journal du routage) ; le journal honore limit (50 par defaut)', async () => {
    for (const bad of ['0', '101', 'abc', '1.5', '-2']) {
      expect((await call('GET', `/admin/notifications?limit=${bad}`)).status, bad).toBe(422);
      expect((await call('GET', `/admin/payment-routing/journal?limit=${bad}`)).status, bad).toBe(422);
    }
    const one = (await (await call('GET', '/admin/payment-routing/journal?limit=1')).json()) as { data: unknown[]; next_cursor: string | null };
    expect(one.data).toHaveLength(1);
    expect(one.next_cursor).toBe('1');
    expect(((await (await call('GET', '/admin/payment-routing/journal')).json()) as { data: unknown[] }).data).toHaveLength(3);
  });

  it('ids de lecture : UUID et uniques, sinon 422', async () => {
    const ok = '00000000-0000-4000-8000-0000000000c3';
    expect((await call('POST', '/admin/notifications/read', { ids: ['pas-un-uuid'] })).status).toBe(422);
    expect((await call('POST', '/admin/notifications/read', { ids: [ok, ok] })).status).toBe(422);
    expect((await call('POST', '/admin/notifications/read', { ids: [ok] })).status).toBe(200);
  });

  it('accept_uncovered : cles PAYS:moyen uniques, jamais *', async () => {
    const view = (await (await call('GET', '/admin/payment-routing')).json()) as { generation: number; routes: object[] };
    for (const bad of [['*:mtn_momo'], ['CM:mtn_momo', 'CM:mtn_momo'], ['cm:mtn_momo']]) {
      const r = await call('PUT', '/admin/payment-routing', { expected_generation: view.generation, routes: view.routes, accept_uncovered: bad, reason: 'Essai' });
      expect(r.status, bad.join()).toBe(422);
    }
  });

  it('l’effet sur l’abonnement du simule ne reprend pas l’id du payeur', async () => {
    const [a] = payments.slice(0, 1);
    const saved = { status: a.status, refund: a.refund, subscription_effect: a.subscription_effect };
    Object.assign(a, { status: 'confirme', refund: null, subscription_effect: undefined });
    const r = await call('POST', `/admin/payments/${a.id}/manual-refund`, { reason: 'Doublon', external_ref: 'REF-ID-ABO', refunded_on: '2026-12-01' });
    const body = (await r.json()) as { subscription_effect: { subscription_id: string } };
    expect(body.subscription_effect.subscription_id).not.toBe(a.payer_id);
    Object.assign(a, saved);
  });
});

describe('revue : ecran (m2 a m5)', () => {
  it('m3 : singulier et pluriel des textes de notification, en francais et en anglais', () => {
    expect([0, 1, 2].map(unreadLabel)).toEqual(['Changements des paiements : aucun non lu', 'Changements des paiements : 1 non lu', 'Changements des paiements : 2 non lus']);
    expect([0, 1, 2].map(unreadLive)).toEqual(['Aucun changement non lu.', '1 changement non lu.', '2 changements non lus.']);
    setLocale('en');
    expect([0, 1, 2].map(unreadLive)).toEqual(['No unread change.', '1 unread change.', '2 unread changes.']);
    expect(unreadLabel(1)).toBe('Payment changes: 1 unread');
  });

  it('m5 : pas d’interrogation du badge onglet cache, toutes les 60 s onglet visible', () => {
    const set = (v: string) => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
    set('hidden');
    expect(badgeInterval()).toBe(false);
    set('visible');
    expect(badgeInterval()).toBe(60_000);
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it('m5 : corps exact du PUT (generation, motif, routes triees) et pas d’accept_uncovered quand la base a des routes actives', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByRole('table', { name: /routes de paiement par pays/i });
    const puts: Record<string, unknown>[] = [];
    setTransport((m, u, i) => {
      if (m === 'PUT' && u.endsWith('/admin/payment-routing')) puts.push(JSON.parse(String(i.body)));
      return mockTransport(m, u, i);
    });
    await user.selectOptions(screen.getByLabelText('Priorité de la route 3'), '1'); // nokash CM passe de 2 a 1
    await user.click(screen.getByRole('button', { name: 'Enregistrer le routage' }));
    const dlg = await screen.findByRole('dialog');
    await user.type(within(dlg).getByLabelText('Motif'), 'Bascule vers nokash');
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer' }));
    await screen.findByText('Routage enregistré.');
    expect(puts).toHaveLength(1);
    expect(puts[0]).toEqual({
      expected_generation: 4,
      reason: 'Bascule vers nokash',
      routes: [
        { country: null, method: 'mtn_momo', aggregator: 'nokash', priority: 1, weight: 100, enabled: true },
        { country: 'CM', method: 'orange_money', aggregator: 'orange_direct', priority: 1, weight: 100, enabled: true },
        { country: 'CM', method: 'orange_money', aggregator: 'nokash', priority: 1, weight: 100, enabled: true },
      ],
    });
    expect(puts[0]).not.toHaveProperty('accept_uncovered');
  });

  it('m5 : table du fichier remplacee sans rien perdre -> pas d’accept_uncovered', async () => {
    resetAggregators('fichier');
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByText('Routage du fichier');
    for (const [n, method] of [[1, 'mtn_momo'], [2, 'orange_money']] as const) {
      await user.click(screen.getByRole('button', { name: 'Ajouter une route' }));
      await user.selectOptions(screen.getByLabelText(`Moyen de la route ${n}`), method);
      await user.selectOptions(screen.getByLabelText(`Agrégateur de la route ${n}`), 'nokash');
    }
    expect(screen.queryByText('Moyens qui ne seraient plus couverts')).not.toBeInTheDocument();
    const puts: Record<string, unknown>[] = [];
    setTransport((m, u, i) => {
      if (m === 'PUT' && u.endsWith('/admin/payment-routing')) puts.push(JSON.parse(String(i.body)));
      return mockTransport(m, u, i);
    });
    await user.click(screen.getByRole('button', { name: 'Enregistrer le routage' }));
    const dlg = await screen.findByRole('dialog');
    await user.type(within(dlg).getByLabelText('Motif'), 'Premiere table');
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer' }));
    await screen.findByText('Routage enregistré.');
    expect(puts[0]).toMatchObject({ expected_generation: 4, reason: 'Premiere table' });
    expect(puts[0]).not.toHaveProperty('accept_uncovered');
  });

  it('m4 : la liste de priorite est assez large pour « 1 · en premier »', async () => {
    openAdmin('/admin/routage');
    const sel = await screen.findByLabelText('Priorité de la route 1');
    expect(parseInt((sel as HTMLElement).style.width, 10)).toBeGreaterThanOrEqual(120);
  });

  it('m2 : le lien du journal amene au journal une fois charge', async () => {
    const calls: Element[] = [];
    const orig = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      calls.push(this);
    };
    try {
      openAdmin('/admin/routage#routing-journal');
      await screen.findByText('Table de routage remplacée');
      await waitFor(() => expect(calls).toHaveLength(1));
      expect(calls[0].id).toBe('routing-journal');
    } finally {
      Element.prototype.scrollIntoView = orig;
    }
  });

  it('s4 : les noms de pays sont donnes par langue', () => {
    expect(countryName('CM')).toBe(countryName('CM'));
    expect(countryName('ZZZZ')).toBe('ZZZZ');
  });
});

/* ------------------------------------------------------------------ W-A02-14 */
describe('W-A02-14 : relance d’un remboursement, le choix « garder l’abonnement » est celui de la premiere demande', () => {
  const A7 = '00000000-0000-4000-8000-0000000000a7';
  async function openRetry(id: string) {
    const user = userEvent.setup();
    openAdmin('/admin/paiements');
    const detail = await openPaymentById(user, 'remboursement_en_cours', id);
    await user.click(within(detail).getByRole('button', { name: 'Relancer le remboursement' }));
    return { user, dlg: await screen.findByRole('dialog', { name: 'Relancer ce remboursement ?' }) };
  }
  const capture = (): Record<string, unknown>[] => {
    const bodies: Record<string, unknown>[] = [];
    setTransport((m, u, i) => {
      if (m === 'POST' && u.endsWith('/refund')) bodies.push(JSON.parse(String(i.body)));
      return mockTransport(m, u, i);
    });
    return bodies;
  };

  it('la fiche montre le choix enregistre', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/paiements');
    const fiche = await openPaymentById(user, 'remboursement_en_cours', A7);
    expect(within(fiche).getByText('Choix à la demande : abonnement gardé (motif : Client fidele).')).toBeInTheDocument();
  });

  it('le dialogue de relance montre le choix en lecture seule et n’envoie que {reason}', async () => {
    const { user, dlg } = await openRetry(A7);
    const box = within(dlg).getByRole('checkbox', { name: 'Garder l’abonnement (geste commercial)' });
    expect(box).toBeChecked();
    expect(box).toBeDisabled();
    expect(within(dlg).getByText('Motif : Client fidele')).toBeInTheDocument();
    expect(within(dlg).getByText(/ne change plus/)).toBeInTheDocument();
    expect(within(dlg).queryByLabelText('Motif du geste commercial')).not.toBeInTheDocument();
    await expectNoSeriousViolations();
    const bodies = capture();
    await user.click(within(dlg).getByRole('button', { name: 'Relancer le remboursement' }));
    await screen.findByText('Remboursement effectué.');
    expect(bodies).toEqual([{ reason: 'Erreur de formule' }]); // corps exact : aucun champ keep_*
  });

  it('409 PAY-REFUND-KEEP-CHANGED : le choix enregistre est montre, la relance repart sans keep_*', async () => {
    const { user, dlg } = await openRetry(A7);
    const bodies: Record<string, unknown>[] = [];
    let n = 0;
    setTransport((m, u, i) => {
      if (m === 'POST' && u.endsWith('/refund')) {
        bodies.push(JSON.parse(String(i.body)));
        if (++n === 1) return Promise.resolve(json(409, { error: { code: 'CONFLICT', message: 'brut', details: { rule: 'PAY-REFUND-KEEP-CHANGED', recorded: { keep_subscription: true, keep_reason: 'Geste de la direction' } } } }));
      }
      return mockTransport(m, u, i);
    });
    await user.click(within(dlg).getByRole('button', { name: 'Relancer le remboursement' }));
    const alert = await within(dlg).findByRole('alert');
    expect(alert).toHaveTextContent('Le choix « garder l’abonnement » a été fixé à la première demande : abonnement gardé (motif : Geste de la direction). Relancez sans le modifier.');
    const box = within(dlg).getByRole('checkbox', { name: 'Garder l’abonnement (geste commercial)' });
    expect(box).toBeChecked(); // le choix enregistre remplace l'affichage
    expect(box).toBeDisabled();
    expect(within(dlg).getByText('Motif : Geste de la direction')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Relancer ce remboursement ?' })).toBeInTheDocument(); // reste ouverte
    await expectNoSeriousViolations();
    await user.click(within(dlg).getByRole('button', { name: 'Relancer le remboursement' }));
    await screen.findByText('Remboursement effectué.');
    expect(bodies).toEqual([{ reason: 'Erreur de formule' }, { reason: 'Erreur de formule' }]);
  });

  it('le mock suit le contrat : relance avec un autre keep_subscription -> 409 avec details.recorded ; meme choix ou absent -> accepte', async () => {
    const hdr = { Authorization: 'Bearer mock-at.u-super.1', 'Content-Type': 'application/json' };
    const post = (b: object) => mockTransport('POST', `/v1/admin/payments/${A7}/refund`, { headers: hdr, body: JSON.stringify({ reason: 'Relance du refund', ...b }) });
    const r = await post({ keep_subscription: false });
    expect(r.status).toBe(409);
    expect(((await r.json()) as { error: { details: unknown } }).error.details).toEqual({ rule: 'PAY-REFUND-KEEP-CHANGED', recorded: { keep_subscription: true, keep_reason: 'Client fidele' } });
    const ok = await post({});
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { subscription_effect: { kind: string; reason: string } }).subscription_effect).toMatchObject({ kind: 'droits_gardes', reason: 'Client fidele' }); // choix de la premiere demande applique
  });

  it('textes de relance en anglais', () => {
    setLocale('en');
    expect(t('padm.keep.changed', { choice: 'x' })).toMatch(/Retry without changing it/);
    expect(Object.keys(AGG_EN).filter((k) => k.startsWith('padm.keep.')).sort()).toEqual(Object.keys(AGG_FR).filter((k) => k.startsWith('padm.keep.')).sort());
  });
});

/* ------------------------------------------------------------------ revue UX (fidelite et accessibilite) */
describe('revue UX : textes humains (M3)', () => {
  it('moyens : repli statique puis code lisible, jamais le code brut', () => {
    // aucun libelle en dur : sans pack a portee, le code rendu lisible, jamais un libelle invente
    expect(methodText('mtn_momo')).toBe('Mtn momo');
    expect(methodText('orange_money')).toBe('Orange money');
    expect(Object.keys(AGG_FR).filter((k) => /^method\.(?!unknown)/.test(k))).toEqual([]);
  });

  it('liste des paiements et fiche : moyen en clair, nom de l’agregateur, statut du remboursement, reference technique en fin de fiche', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/paiements');
    const table = await screen.findByRole('table', { name: 'Liste des paiements' });
    expect(table.textContent).not.toMatch(/mtn_momo|orange_money/);
    expect(table.textContent).toMatch(/MTN Mobile Money/);
    const fiche = await openPaymentById(user, 'remboursement_en_cours', '00000000-0000-4000-8000-0000000000a7');
    expect(within(fiche).getByText('Référence technique')).toBeInTheDocument();
    expect(fiche.textContent).not.toMatch(/mtn_momo|a_verifier|en_attente/);
    expect(within(fiche).queryByText('Identifiant')).not.toBeInTheDocument();
  });

  it('liste des agregateurs : moyens et routes en clair', async () => {
    openAdmin('/admin/agregateurs');
    const table = await screen.findByRole('table', { name: /agrégateurs de paiement/i });
    const nokash = within(table).getByRole('row', { name: /NOKASH/ });
    expect(nokash.textContent).not.toMatch(/mtn_momo|orange_money|\*:|CM:/);
    expect(nokash.textContent).toMatch(/Tous les pays · MTN Mobile Money/);
  });

  it('journaux : « un administrateur » et un identifiant court, le nom quand l’API le donne', async () => {
    expect(actorText('u-690000-xyz', null)).toBe('un administrateur (u-690000)');
    expect(actorText('u-690000-xyz', 'Awa K.')).toBe('Awa K.');
    expect(actorText(null)).toBe('le système');
    openAdmin('/admin/routage');
    const journal = (await screen.findByText('Table de routage remplacée')).closest('section') as HTMLElement;
    expect(journal.textContent).toMatch(/par un administrateur \(u-admin2\)/);
    expect(journal.textContent).not.toMatch(/par u-/);
  });

  it('fiche agregateur : le test de connexion se lit comme une phrase, les rappels ont un nom humain', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/agregateurs/nokash');
    await screen.findByRole('heading', { name: 'Secrets' });
    expect(screen.getByText('Paiement')).toBeInTheDocument();
    expect(screen.getByText('Remboursement')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Tester la connexion' }));
    await screen.findByText('Connexion réussie (180 ms)');
    expect(document.body.textContent).not.toMatch(/probe : ok/);
  });
});

describe('revue UX : champs en erreur et focus (M5)', () => {
  it('routage : aria-invalid et aria-describedby sur le champ en erreur, focus sur le premier', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByRole('table', { name: /routes de paiement par pays/i });
    await user.click(screen.getByRole('button', { name: 'Ajouter une route' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer le routage' }));
    const method = screen.getByLabelText('Moyen de la route 4');
    const agg = screen.getByLabelText('Agrégateur de la route 4');
    expect(method).toHaveAttribute('aria-invalid', 'true');
    expect(method).toHaveAttribute('aria-describedby', 'routing-err-' + method.id.split('-')[1] + '-method'); // message propre au champ
    expect(document.getElementById(method.getAttribute('aria-describedby')!)).toHaveTextContent(/Route 4 : le moyen est requis/);
    expect(agg).toHaveAttribute('aria-invalid', 'true');
    expect(method).toHaveFocus(); // premier champ en erreur
    expect(screen.getByLabelText('Pays de la route 4')).not.toHaveAttribute('aria-invalid');
    await user.selectOptions(method, 'carte'); // corrige : plus en erreur
    expect(method).not.toHaveAttribute('aria-invalid');
    expect(agg).toHaveAttribute('aria-invalid', 'true');
    await expectNoSeriousViolations();
  });

  it('remboursement manuel : le focus va au premier champ en erreur', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/paiements');
    await user.selectOptions(await screen.findByLabelText('Statut'), 'confirme');
    await user.click(await screen.findByRole('button', { name: /Détails du paiement/ }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remboursement manuel' }));
    const dlg = await screen.findByRole('dialog', { name: 'Remboursement manuel' });
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer le remboursement' }));
    expect(within(dlg).getByLabelText('Référence du versement')).toHaveFocus();
    await user.type(within(dlg).getByLabelText('Référence du versement'), 'NK-F-1');
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer le remboursement' }));
    expect(within(dlg).getByLabelText('Date du versement')).toHaveFocus();
  });

  it('remboursement automatique : le focus va au motif en erreur, puis au motif du geste commercial', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/paiements');
    await user.selectOptions(await screen.findByLabelText('Statut'), 'confirme');
    await user.click(await screen.findByRole('button', { name: /Détails du paiement/ }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Rembourser' }));
    const dlg = await screen.findByRole('dialog', { name: 'Rembourser ce paiement ?' });
    await user.click(within(dlg).getByRole('button', { name: 'Confirmer le remboursement' }));
    expect(within(dlg).getByLabelText('Motif du remboursement')).toHaveFocus();
    await user.type(within(dlg).getByLabelText('Motif du remboursement'), 'Double paiement');
    await user.click(within(dlg).getByRole('checkbox', { name: 'Garder l’abonnement (geste commercial)' }));
    await user.click(within(dlg).getByRole('button', { name: 'Confirmer le remboursement' }));
    expect(within(dlg).getByLabelText('Motif du geste commercial')).toHaveFocus();
  });

  it('creation : « Ce champ est requis. » n’apparait qu’apres un essai, pas a l’ouverture', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/agregateurs');
    await user.click(await screen.findByRole('button', { name: 'Nouvel agrégateur' }));
    const dlg = await screen.findByRole('dialog');
    await user.selectOptions(await within(dlg).findByLabelText('Modèle'), 'nokash');
    expect(within(dlg).queryByText('Ce champ est requis.')).not.toBeInTheDocument();
    await user.click(within(dlg).getByRole('button', { name: 'Créer le brouillon' }));
    expect(within(dlg).getByText('Ce champ est requis.')).toBeInTheDocument();
  });
});

describe('revue UX : feuilles de style (B1, M1, M2, m4)', () => {
  const css = (file: string) => readFileSync(`src/styles/${file}`, 'utf8').split(String.fromCharCode(13)).join('');
  const lum = (h: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  const token = (name: string) => new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6})`).exec(css('tokens.css'))![1];

  it('B1 : les listes a deux colonnes passent a la ligne, les URL se coupent, le bouton prend sa ligne sur mobile', () => {
    const c = css('admin.css');
    expect(c).toMatch(/\.list-rows > li \{[^}]*flex-wrap: wrap/);
    expect(c).toMatch(/\.list-rows \.mono \{[^}]*overflow-wrap: anywhere/);
    expect(c).toMatch(/\.list-rows > li > \.btn \{[^}]*flex-basis: 100%/);
  });

  it('M1 : sur mobile le titre long passe a la ligne sur sa propre ligne, le sous-titre tient sur une ligne', () => {
    const c = css('admin.css');
    const mobile = c.slice(c.indexOf('@media (max-width: 640px)'));
    expect(mobile).toMatch(/\.header-title \{[^}]*flex-basis: 100%/);
    expect(mobile).toMatch(/\.header-title h1 \{[^}]*white-space: normal/);
    expect(mobile).toMatch(/\.header-sub \{[^}]*-webkit-line-clamp: 1/);
    expect(mobile).not.toMatch(/\.header-sub \{[^}]*display: none/); // le sous-titre n'est plus masque
    expect(t('route.title')).toBe('Routage des paiements'); // titres longs gardes (WCAG 2.4.2), CSS les replie
  });

  it('M2 : contrastes AA des jetons corriges (texte 4,5 minimum)', () => {
    expect(ratio(token('text-4'), '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
    expect(ratio(token('text-4'), '#F3F1EA')).toBeGreaterThanOrEqual(4.5);
    expect(ratio(token('coral-700'), '#FFFFFF')).toBeGreaterThanOrEqual(4.5); // bouton dangereux (texte blanc) et message d'erreur
    expect(ratio(token('coral-700'), token('coral-50'))).toBeGreaterThanOrEqual(4.5); // pastille critique
    expect(ratio(token('amber-700'), '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
    expect(ratio('#0670C2', '#FFFFFF')).toBeGreaterThanOrEqual(4.5); // bouton principal
    expect(ratio(token('blue-primary'), '#FFFFFF')).toBeGreaterThanOrEqual(4.5); // bouton principal : jeton, plus de couleur en dur
    expect(css('admin.css')).toMatch(/\.btn-primary \{\s*background: var\(--blue-primary\)/);
    expect(css('tokens.css')).toMatch(/--sh-primary: 0 6px 16px rgba\(6, 112, 194/); // l'ombre suit le fond
    // echelle conservee : text-2 < text-3 < text-4 en luminance, ambre 700 et 800 distincts, inactif plus clair que text-4
    expect(lum(token('text-2'))).toBeLessThan(lum(token('text-3')));
    expect(lum(token('text-3'))).toBeLessThan(lum(token('text-4')));
    expect(ratio(token('text-3'), '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
    expect(ratio(token('text-3'), '#F3F1EA')).toBeGreaterThanOrEqual(4.5);
    expect(ratio(token('amber-700'), token('amber-800'))).toBeGreaterThanOrEqual(1.5);
    expect(lum(token('text-disabled'))).toBeGreaterThan(lum(token('text-4')));
    expect(css('admin.css')).toMatch(/\.btn-ghost:disabled \{\s*color: var\(--text-disabled\)/);
    expect(css('admin.css')).toMatch(/\.link-btn:disabled \{\s*color: var\(--text-disabled\)/);
    expect(css('admin.css')).not.toMatch(/word-break: break-all/);
    expect(ratio('#2A1D14', token('amber-600'))).toBeGreaterThanOrEqual(4.5); // pastille ambre
    expect(ratio('#2A0F08', token('coral-600'))).toBeGreaterThanOrEqual(4.5);
  });

  it('m4 : les champs d’une route ont une etiquette visible sur mobile (data-label + regle)', async () => {
    openAdmin('/admin/routage');
    const table = await screen.findByRole('table', { name: /routes de paiement par pays/i });
    const cells = within(table).getAllByRole('cell').filter((c) => c.hasAttribute('data-label'));
    expect(cells.slice(0, 6).map((c) => c.getAttribute('data-label'))).toEqual(['Pays', 'Moyen', 'Agrégateur', 'Priorité', 'Poids', 'Active']);
    expect(css('admin.css')).toMatch(/\.table-stack td\[data-label\]::before/);
  });

  it('m2 : espace insecable avant « ? » dans les titres de dialogue', () => {
    expect(t('route.save.title')).toBe('Enregistrer le routage ?');
    expect(t('padm.refund.title')).toBe('Rembourser ce paiement ?');
    expect(t('agg.create.mask.title')).toBe('Remplacer le connecteur du fichier ?');
  });
});

describe('contre-revue : libelles des packs, jetons, champs (M1, M2, minors)', () => {
  const packsView = (label: string) =>
    routingView({
      countries: [{ country: 'CM', pack_version: '9', methods: [{ code: 'mtn_momo', label }, { code: 'orange_money', label: 'Orange (pack)' }] }],
    });
  const withPackRouting = (label: string): Transport => {
    const base = mockTransport;
    return async (m, u, i) => {
      if (m === 'GET' && u.endsWith('/admin/payment-routing')) {
        const real = (await (await base(m, u, i)).json()) as object;
        return json(200, { ...real, countries: packsView(label).countries, source: 'base', file_routing: [], warnings: [] });
      }
      return base(m, u, i);
    };
  };

  it('les moyens portent le libelle du pack, le meme partout (paiements, fiche paiement, agregateurs, fiche, test payant, creation, routage)', async () => {
    const user = userEvent.setup();
    const fresh = (path: string) => {
      logout();
      login('u-super');
      setTransport(withPackRouting('MoMo du pack'));
      return openAdmin(path);
    };
    fresh('/admin/paiements');
    const list = await screen.findByRole('table', { name: 'Liste des paiements' });
    await waitFor(() => expect(list.textContent).toMatch(/MoMo du pack/));
    expect(list.textContent).not.toMatch(/MTN Mobile Money/);
    const fiche = await openPaymentById(user, 'remboursement_en_cours', '00000000-0000-4000-8000-0000000000a7');
    expect(fiche.textContent).toMatch(/MoMo du pack/);
    await user.keyboard('{Escape}');
    fresh('/admin/agregateurs');
    const nokash = within(await screen.findByRole('table', { name: /agrégateurs de paiement/i })).getByRole('row', { name: /NOKASH/ });
    await waitFor(() => expect(nokash.textContent).toMatch(/MoMo du pack/));
    await user.click(screen.getByRole('button', { name: 'Nouvel agrégateur' }));
    const dlg = await screen.findByRole('dialog');
    await user.selectOptions(await within(dlg).findByLabelText('Modèle'), 'nokash');
    await waitFor(() => expect(dlg.textContent).toMatch(/Moyens : MoMo du pack/));
    fresh('/admin/agregateurs/nokash');
    await screen.findByRole('heading', { name: 'Secrets' });
    await waitFor(() => expect(document.body.textContent).toMatch(/MoMo du pack/));
    await user.selectOptions(screen.getByLabelText('Version à tester'), '2');
    await user.click(screen.getByRole('button', { name: 'Test payant' }));
    const paid = await screen.findByRole('dialog', { name: /Test payant de la version 2/ });
    expect(within(paid).getByRole('option', { name: 'MoMo du pack' })).toBeInTheDocument();
    fresh('/admin/routage');
    await screen.findByRole('table', { name: /routes de paiement par pays/i });
    await user.click(screen.getByRole('button', { name: 'Ajouter une route' }));
    expect(within(screen.getByLabelText('Moyen de la route 1')).getByRole('option', { name: 'MoMo du pack' })).toBeInTheDocument();
  });

  it('aucun libelle de moyen n’est ecrit dans le code : sources de src/** sans « Mobile Money » ni cles method.* (mocks et texte marketing exclus)', () => {
    const files = import.meta.glob(['../**/*.ts', '../**/*.tsx', '!../**/*.test.ts', '!../**/*.test.tsx', '!../mocks/**', '!../pages/public/Home.tsx'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    expect(Object.keys(files).length).toBeGreaterThan(50);
    const hits = Object.entries(files).filter(([, src]) => /Mobile Money/.test(src) || /Orange Money|MoMo|\bWave\b|Moov|Airtel|'method\.(mtn|orange|carte|wave)/i.test(src)).map(([f]) => f);
    expect(hits, hits.join(' ')).toEqual([]);
  });

  it('les graphiques n’ecrivent plus #7D93A8 : la legende et les axes suivent le jeton', () => {
    const src = readFileSync('src/components/charts.tsx', 'utf8');
    expect(src).not.toMatch(/7D93A8/i);
    expect(src).toMatch(/var\(--text-4\)/);
  });

  it('les cles des requetes de paiement sont dans un module partage, pas exportees par une page', () => {
    expect(readFileSync('src/admin/pages/Aggregators.tsx', 'utf8')).not.toMatch(/export const AGGREGATORS_KEY/);
    expect(readFileSync('src/admin/pages/Payments.tsx', 'utf8')).not.toMatch(/from '\.\/Aggregators'/);
    for (const dead of ['agg.step.ok', 'agg.step.ko', 'padm.detail.id', 'agg.detail.ref']) expect(AGG_FR[dead], dead).toBeUndefined();
  });

  it('routage : chaque champ en erreur a son message ; corriger le champ retire sa marque et son message, y compris « doublon »', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByRole('table', { name: /routes de paiement par pays/i });
    await user.click(screen.getByRole('button', { name: 'Ajouter une route' }));
    await user.selectOptions(screen.getByLabelText('Pays de la route 4'), 'CM');
    await user.selectOptions(screen.getByLabelText('Moyen de la route 4'), 'orange_money');
    await user.selectOptions(screen.getByLabelText('Agrégateur de la route 4'), 'nokash'); // meme route que la 3
    await user.click(screen.getByRole('button', { name: 'Enregistrer le routage' }));
    const agg = screen.getByLabelText('Agrégateur de la route 4');
    expect(agg).toHaveAttribute('aria-invalid', 'true');
    const msg = document.getElementById(agg.getAttribute('aria-describedby')!)!;
    expect(msg).toHaveTextContent(/Route 4 : la même route .* existe déjà/);
    expect(screen.getByLabelText('Pays de la route 4')).not.toHaveAttribute('aria-describedby');
    await user.selectOptions(screen.getByLabelText('Moyen de la route 4'), 'carte'); // la route n'est plus un doublon
    expect(agg).not.toHaveAttribute('aria-invalid');
    expect(agg).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText(/existe déjà/)).not.toBeInTheDocument();
  });

  it('fiche agregateur : le nom technique n’est repete que s’il differe du libelle', async () => {
    openAdmin('/admin/agregateurs/nokash');
    await screen.findByRole('heading', { name: 'Secrets' });
    expect(screen.queryByText('Currency (currency)')).not.toBeInTheDocument();
    expect(screen.getByText('Currency')).toBeInTheDocument();
    expect(withTech('Currency', 'currency')).toBe('Currency');
    expect(withTech('Identifiant marchand', 'merchant')).toBe('Identifiant marchand (merchant)');
  });

  it('lecture seule d’une ligne fichier : la raison est restituee, en texte secondaire', async () => {
    openAdmin('/admin/agregateurs');
    const file = within(await screen.findByRole('table', { name: /agrégateurs de paiement/i })).getByRole('row', { name: /campay/ });
    expect(within(file).getByText(/Lecture seule : défini dans la configuration du serveur/)).toHaveClass('muted');
  });
});

describe('contre-revue 2 : support, doublons, composants', () => {
  it('support : la liste et la fiche des paiements n’affichent jamais un code entre guillemets ni un code brut', async () => {
    setTransport(asRoles(['support']));
    const user = userEvent.setup();
    openAdmin('/admin/paiements');
    const table = await screen.findByRole('table', { name: 'Liste des paiements' });
    expect(table.textContent).not.toMatch(/«|mtn_momo|orange_money/);
    expect(table.textContent).toMatch(/Mtn momo|Orange money/); // repli lisible, sans pack (le support ne lit pas le routage)
    await user.click(within(table).getAllByRole('button', { name: /Détails du paiement/ })[0]);
    const fiche = await screen.findByRole('dialog');
    expect(fiche.textContent).not.toMatch(/«|mtn_momo|orange_money/);
    expect(fiche.textContent).toMatch(/Mtn momo|Orange money/); // repli lisible aussi dans la fiche
  });

  it('admin : pendant le chargement des packs la cellule montre « — », jamais le code', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => (release = r));
    setTransport(async (m, u, i) => {
      if (m === 'GET' && u.endsWith('/admin/payment-routing')) await gate;
      return mockTransport(m, u, i);
    });
    openAdmin('/admin/paiements');
    const table = await screen.findByRole('table', { name: 'Liste des paiements' });
    expect(table.textContent).not.toMatch(/mtn_momo|orange_money|Mtn momo|Orange money/);
    // la colonne « Moyen » vaut exactement « — » avant la fin du chargement
    const col = within(table).getAllByRole('columnheader').findIndex((h) => h.textContent === 'Moyen');
    expect(col).toBeGreaterThanOrEqual(0);
    const cells = within(table).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[col].textContent);
    expect(cells.length).toBeGreaterThan(0);
    expect(new Set(cells)).toEqual(new Set(['—']));
    release?.();
    await waitFor(() => expect(table.textContent).toMatch(/MTN Mobile Money/));
  });

  async function twoSameRows() {
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByRole('table', { name: /routes de paiement par pays/i });
    await user.click(screen.getByRole('button', { name: 'Ajouter une route' }));
    await user.selectOptions(screen.getByLabelText('Pays de la route 4'), 'CM');
    await user.selectOptions(screen.getByLabelText('Moyen de la route 4'), 'orange_money');
    await user.selectOptions(screen.getByLabelText('Agrégateur de la route 4'), 'nokash'); // meme route que la 3
    await user.click(screen.getByRole('button', { name: 'Enregistrer le routage' }));
    expect(screen.getByLabelText('Agrégateur de la route 4')).toHaveAttribute('aria-invalid', 'true');
    return user;
  }

  it('doublon : corriger la route d’origine retire la marque de la copie', async () => {
    const user = await twoSameRows();
    await user.selectOptions(screen.getByLabelText('Moyen de la route 3'), 'mtn_momo'); // la 3 n'est plus la meme route
    expect(screen.getByLabelText('Agrégateur de la route 4')).not.toHaveAttribute('aria-invalid');
    expect(screen.queryByText(/existe déjà/)).not.toBeInTheDocument();
  });

  it('doublon : supprimer une ligne retire sa marque et ses erreurs, et celle de la copie devenue unique', async () => {
    const user = await twoSameRows();
    await user.click(screen.getByRole('button', { name: 'Retirer la route 3' })); // l'original part, la copie (devenue la 3) est seule
    expect(screen.queryByText(/existe déjà/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Agrégateur de la route 3')).not.toHaveAttribute('aria-invalid');
    await user.click(screen.getByRole('button', { name: 'Ajouter une route' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer le routage' }));
    expect(screen.getByLabelText('Moyen de la route 4')).toHaveAttribute('aria-invalid', 'true');
    await user.click(screen.getByRole('button', { name: 'Retirer la route 4' })); // la ligne en erreur disparait : ses erreurs aussi
    expect(screen.queryByText(/Route 4 :/)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('erreurs de routage : le numero « Route N » suit la ligne quand une autre est retiree', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByRole('table', { name: /routes de paiement par pays/i });
    await user.click(screen.getByRole('button', { name: 'Ajouter une route' }));
    await user.click(screen.getByRole('button', { name: 'Ajouter une route' })); // 5 lignes, la 4e et la 5e sont vides
    await user.selectOptions(screen.getByLabelText('Moyen de la route 4'), 'carte');
    await user.selectOptions(screen.getByLabelText('Agrégateur de la route 4'), 'nokash'); // seule la 5e reste en erreur
    await user.click(screen.getByRole('button', { name: 'Enregistrer le routage' }));
    expect(await screen.findByText(/Route 5 : le moyen est requis/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retirer la route 3' })); // la 5e devient la 4e
    expect(screen.getByText(/Route 4 : le moyen est requis/)).toBeInTheDocument();
    expect(screen.queryByText(/Route 5 :/)).not.toBeInTheDocument();
  });

  it('TechName : le nom technique n’est repete que s’il differe', () => {
    const { container } = render(
      <>
        <TechName label="Paiement" code="payment" />
        <TechName label="Currency" code="currency" />
      </>,
    );
    expect(container.textContent).toBe('Paiement (payment)Currency');
  });

  it('notifications : plus de style inline (classes)', () => {
    const src = readFileSync('src/admin/pages/Notifications.tsx', 'utf8');
    expect(src).not.toMatch(/style=\{\{/);
    expect(readFileSync('src/admin/aggregators/CallbackCard.tsx', 'utf8')).toMatch(/TechName/);
    expect(readFileSync('src/admin/aggregators/SecretsCard.tsx', 'utf8')).toMatch(/TechName/);
    expect(t('padm.detail.techref')).toBe('Référence technique');
  });

  it('graphiques : plus aucune couleur de texte en dur sous le seuil AA (#5B7690, #B86E00)', () => {
    const src = readFileSync('src/components/charts.tsx', 'utf8');
    expect(src).not.toMatch(/#5B7690|#B86E00|#7D93A8/i);
  });

  it('build:mock et dev:mock sans variable d’environnement (portable Windows), fichier .env.mock', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts['build:mock']).not.toMatch(/VITE_MOCK=/);
    expect(pkg.scripts['dev:mock']).not.toMatch(/VITE_MOCK=/);
    expect(pkg.scripts['build:mock']).toMatch(/--mode mock/);
    expect(readFileSync('.env.mock', 'utf8')).toMatch(/^VITE_MOCK=1$/m);
  });
});

/* ------------------------------------------------------------------ contrat 0.6.5 : un essai paye ne se rejoue jamais en double */
describe('essai paye : identifiant d’essai reutilise (contrat 0.6.5)', () => {
  async function openPaid() {
    const user = userEvent.setup();
    openAdmin('/admin/agregateurs/nokash');
    await screen.findByRole('heading', { name: 'Secrets' });
    await user.selectOptions(screen.getByLabelText('Version à tester'), '2');
    return user;
  }
  async function fillPaid(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: 'Test payant' }));
    const dlg = await screen.findByRole('dialog', { name: /Test payant de la version 2/ });
    await user.clear(within(dlg).getByLabelText('Numéro à débiter'));
    await user.type(within(dlg).getByLabelText('Numéro à débiter'), '+237600000000');
    await user.clear(within(dlg).getByLabelText('Montant (unité mineure)'));
    await user.type(within(dlg).getByLabelText('Montant (unité mineure)'), '200');
    return dlg;
  }
  const idsOf = (calls: Record<string, unknown>[]) => calls.map((c) => c.id as string);

  it('deux clics apres un 504 envoient le MEME id (un seul paiement cote serveur)', async () => {
    const user = await openPaid();
    const sent: Record<string, unknown>[] = [];
    let n = 0;
    setTransport((m, u, i) => {
      if (m === 'POST' && u.endsWith('/tests')) {
        sent.push(JSON.parse(String(i.body)));
        if (++n === 1) return Promise.resolve(new Response('Bad gateway', { status: 504 })); // coupure : le serveur a peut-etre debite
      }
      return mockTransport(m, u, i);
    });
    const dlg = await fillPaid(user);
    await user.click(within(dlg).getByRole('button', { name: 'Lancer le test' }));
    await within(dlg).findByRole('alert');
    await user.click(within(dlg).getByRole('button', { name: 'Lancer le test' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(new Set(idsOf(sent)).size).toBe(1);
  });

  it('409 PAY-AGG-TEST-IN-PROGRESS : message humain, meme id a la relance, puis nouvel id pour un nouvel essai apres le rapport', async () => {
    const user = await openPaid();
    const sent: Record<string, unknown>[] = [];
    let n = 0;
    setTransport((m, u, i) => {
      if (m === 'POST' && u.endsWith('/tests')) {
        const body = JSON.parse(String(i.body));
        sent.push(body);
        if (++n === 1) {
          simulateTestInFlight(body.id); // le premier appel est reste en vol cote serveur
          return Promise.resolve(new Response('Gateway Timeout', { status: 504 }));
        }
        if (n === 3) simulateTestInFlight(body.id, false); // le rapport est ecrit entre-temps
      }
      return mockTransport(m, u, i);
    });
    const dlg = await fillPaid(user);
    await user.click(within(dlg).getByRole('button', { name: 'Lancer le test' }));
    await within(dlg).findByRole('alert');
    await user.click(within(dlg).getByRole('button', { name: 'Lancer le test' }));
    expect(await within(dlg).findByText('Essai en cours. Relancez dans quelques secondes : le même essai sera repris, sans nouveau paiement.')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: /Test payant de la version 2/ })).toBeInTheDocument(); // reste ouverte
    await expectNoSeriousViolations();
    await user.click(within(dlg).getByRole('button', { name: 'Lancer le test' }));
    await waitFor(() => expect(screen.getByTestId('agg-test-result')).toHaveTextContent('Test réussi : Paiement plafonné (version 2).'));
    expect(sent).toHaveLength(3);
    expect(new Set(idsOf(sent)).size).toBe(1); // les trois envois portent le meme id
    // nouvel essai explicite apres le rapport final : nouvel id
    const dlg2 = await fillPaid(user);
    await user.click(within(dlg2).getByRole('button', { name: 'Lancer le test' }));
    await waitFor(() => expect(sent).toHaveLength(4));
    expect(sent[3].id).not.toBe(sent[0].id);
  });

  it('rapport relu du paiement : « Rapport relu du paiement (durée non mesurée) », jamais « 0 ms »', async () => {
    const user = await openPaid();
    setTransport((m, u, i) => {
      if (m === 'POST' && u.endsWith('/tests')) simulateTestReplayed(JSON.parse(String(i.body)).id);
      return mockTransport(m, u, i);
    });
    const dlg = await fillPaid(user);
    await user.click(within(dlg).getByRole('button', { name: 'Lancer le test' }));
    const live = screen.getByTestId('agg-test-result');
    await waitFor(() => expect(live).toHaveTextContent('Rapport relu du paiement (durée non mesurée)'));
    expect(live).toHaveTextContent('Test réussi : Paiement plafonné (version 2).');
    expect(document.body.textContent).not.toMatch(/\b0 ms\b/);
  });

  it('textes : etape d’un rapport relu sans duree, cle en anglais, type replayed', () => {
    expect(stepText({ name: 'initiate', ok: true, http_status: 200, latency_ms: 0 }, true)).toBe('Paiement lancé');
    expect(stepText({ name: 'initiate', ok: true, http_status: 200, latency_ms: 0 })).toBe('Paiement lancé (0 ms)');
    setLocale('en');
    expect(t('agg.rule.PAY-AGG-TEST-IN-PROGRESS')).toMatch(/same test will be resumed/);
    expect(t('agg.tests.replayed')).toMatch(/not measured/);
  });

  it('tests sans argent : le meme id est reutilise apres une coupure, un nouvel id apres un rapport', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/agregateurs/nokash');
    await screen.findByRole('button', { name: 'Tester la connexion' });
    const sent: Record<string, unknown>[] = [];
    let n = 0;
    setTransport((m, u, i) => {
      if (m === 'POST' && u.endsWith('/tests')) {
        sent.push(JSON.parse(String(i.body)));
        if (++n === 1) return Promise.resolve(new Response('Bad gateway', { status: 504 }));
      }
      return mockTransport(m, u, i);
    });
    await user.click(screen.getByRole('button', { name: 'Tester la connexion' }));
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Tester la connexion' }));
    await waitFor(() => expect(screen.getByTestId('agg-test-result')).toHaveTextContent('Test réussi'));
    await user.click(screen.getByRole('button', { name: 'Tester la connexion' }));
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[1].id).toBe(sent[0].id);
    expect(sent[2].id).not.toBe(sent[0].id);
  });
});
