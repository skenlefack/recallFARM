import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setTransport, type Transport } from '../api/client';
import type { PlatformRole } from '../api/types';
import { bumpRouting, resetAggregators } from '../mocks/aggregators';
import { payments } from '../mocks/db';
import { mockTransport } from '../mocks/server';
import { expectNoSeriousViolations } from '../test/a11y';
import { setLocale, t } from '../lib/i18n';
import { failingTransport, login, logout, openAdmin } from './testkit';
import { AGG_EN, AGG_FR } from './aggregators/i18n';
import { aggregatorError, aggregatorRights } from './aggregators/common';
import { ApiError } from '../api/client';
import { suggestCode } from './aggregators/CreateAggregator';
import { localToday, manualRefundProblems } from './aggregators/ManualRefund';
import { coverageKey, coverageLabel, duplicateRoutes, fromDraft, lostCoverage, routeProblems, sortRoutes, toDraft } from './pages/PaymentRouting';
import { paymentRights } from './pages/Payments';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Meme serveur simule, mais /me renvoie exactement les roles voulus. */
function asRoles(roles: PlatformRole[]): Transport {
  return async (method, url, init) => {
    if (url.split('?')[0].endsWith('/me')) {
      const real = (await (await mockTransport(method, url, init)).json()) as object;
      return json(200, { ...real, platform_roles: roles });
    }
    return mockTransport(method, url, init);
  };
}

beforeEach(() => {
  resetAggregators();
  // le remboursement manuel modifie la liste partagee du serveur simule : on la remet a l'etat de depart
  for (const p of payments.filter((x) => x.id.endsWith('a2'))) Object.assign(p, { status: 'confirme', refund: null });
  login('u-super');
});
afterEach(() => {
  setLocale('fr');
  logout();
});

describe('droits : platform_admin, ops, support, sans role', () => {
  const me = (r: PlatformRole[]) => ({ platform_roles: r }) as never;
  it('agregateurs et routage : lecture admin et ops, ecriture admin seul, support et sans role rien', () => {
    expect(aggregatorRights(me(['platform_admin']))).toEqual({ read: true, write: true, test: true });
    expect(aggregatorRights(me(['ops']))).toEqual({ read: true, write: false, test: true });
    expect(aggregatorRights(me(['support']))).toEqual({ read: false, write: false, test: false });
    expect(aggregatorRights(me([]))).toEqual({ read: false, write: false, test: false });
  });
  it('remboursement manuel : platform_admin seul', () => {
    expect(paymentRights(me(['platform_admin'])).refund).toBe(true);
    expect(paymentRights(me(['ops'])).refund).toBe(false);
    expect(paymentRights(me(['support'])).refund).toBe(false);
    expect(paymentRights(me([])).refund).toBe(false);
  });
  it.each([
    ['support', ['support'] as PlatformRole[]],
    ['sans role', [] as PlatformRole[]],
  ])('%s : le routage est refuse et n’est pas dans le menu', async (_n, roles) => {
    setTransport(asRoles(roles));
    openAdmin('/admin/routage');
    expect(await screen.findByText('Accès réservé')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Routage' })).not.toBeInTheDocument();
    await expectNoSeriousViolations();
  });
  it('ops : table visible mais en lecture seule, arret global absent', async () => {
    setTransport(asRoles(['ops']));
    openAdmin('/admin/routage');
    const table = await screen.findByRole('table', { name: /routes de paiement/i });
    expect(screen.getByText(/Lecture seule/)).toBeInTheDocument();
    expect(within(table).getByLabelText('Moyen de la route 1')).toBeDisabled();
    expect(within(table).getByLabelText('Agrégateur de la route 1')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Enregistrer le routage' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ajouter une route' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Arrêt global' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Retirer la route/ })).not.toBeInTheDocument();
  });
  it('ops : pas de bouton de creation ni de remboursement manuel', async () => {
    setTransport(asRoles(['ops']));
    openAdmin('/admin/agregateurs');
    await screen.findByRole('table');
    expect(screen.queryByRole('button', { name: 'Nouvel agrégateur' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Routage des paiements' })).toBeInTheDocument();
  });
  it('ops : la fiche d’un paiement confirme n’offre pas le remboursement manuel', async () => {
    setTransport(asRoles(['ops']));
    openAdmin('/admin/paiements');
    const user = userEvent.setup();
    await user.selectOptions(await screen.findByLabelText('Statut'), 'confirme');
    await user.click(await screen.findByRole('button', { name: /Détails du paiement/ }));
    const dlg = await screen.findByRole('dialog');
    expect(within(dlg).queryByRole('button', { name: 'Remboursement manuel' })).not.toBeInTheDocument();
  });
});

describe('fonctions pures du routage', () => {
  const r = (country: string | null, method: string, aggregator = 'x', enabled = true) => ({ country, method, aggregator, priority: 5, enabled });
  const packs = [
    { country: 'CM', pack_version: '1', methods: [{ code: 'mtn_momo', label: 'MTN' }, { code: 'orange_money', label: 'OM' }] },
    { country: 'SN', pack_version: '1', methods: [{ code: 'orange_money', label: 'OM' }, { code: 'wave', label: 'Wave' }] },
  ];
  const file = (method: string, shadowed = false) => ({ country: null, method, connector: 'f', shadowed });
  it('cle de couverture', () => {
    expect(coverageKey({ country: null, method: 'a' })).toBe('*:a');
    expect(coverageKey({ country: 'SN', method: 'a' })).toBe('SN:a');
  });
  it('couvertures perdues : regle du contrat 0.6.0 (routes du fichier non masquees x pays, cles PAYS:moyen, jamais *)', () => {
    const view = { routes: [], file_routing: [file('mtn_momo'), file('orange_money')], countries: packs };
    // rien dans le brouillon : tout ce que le fichier sert dans un pack est perdu, par pays
    expect(lostCoverage(view, [])).toEqual(['CM:mtn_momo', 'CM:orange_money', 'SN:orange_money']);
    // une route tout pays couvre tous les pays dont le pack a le moyen
    expect(lostCoverage(view, [r(null, 'orange_money')])).toEqual(['CM:mtn_momo']);
    // une route d'un pays ne couvre que ce pays
    expect(lostCoverage(view, [r('CM', 'mtn_momo'), r('CM', 'orange_money')])).toEqual(['SN:orange_money']);
    // une route desactivee ne couvre rien
    expect(lostCoverage(view, [r(null, 'mtn_momo', 'x', false), r(null, 'orange_money')])).toEqual(['CM:mtn_momo']);
    // un moyen du fichier absent du pack d'un pays n'est pas perdu pour ce pays (wave n'est pas au fichier)
    expect(lostCoverage(view, [r(null, 'mtn_momo'), r(null, 'orange_money')])).toEqual([]);
  });
  it('couvertures perdues : routes du fichier masquees ignorees, rien si la base a deja une route active', () => {
    expect(lostCoverage({ routes: [], file_routing: [file('mtn_momo', true)], countries: packs }, [])).toEqual([]);
    expect(lostCoverage({ routes: [r(null, 'mtn_momo', 'x', false)], file_routing: [file('mtn_momo')], countries: packs }, [])).toEqual(['CM:mtn_momo']);
    expect(lostCoverage({ routes: [r(null, 'mtn_momo')], file_routing: [file('mtn_momo')], countries: packs }, [])).toEqual([]);
    // une route du fichier qui ne vise qu'un pays n'engage que ce pays
    expect(lostCoverage({ routes: [], file_routing: [{ country: 'SN', method: 'orange_money', connector: 'f', shadowed: false }], countries: packs }, [])).toEqual(['SN:orange_money']);
    expect(lostCoverage({ routes: [], file_routing: [file('mtn_momo')], countries: [] }, [])).toEqual([]);
  });
  it('tri par priorite croissante : 1 passe en premier, tri stable', () => {
    const rs = [r(null, 'a', 'p9'), r(null, 'b', 'p1'), r(null, 'c', 'p5'), r(null, 'd', 'p1b')].map((x, i) => ({ ...x, priority: [9, 1, 5, 1][i] }));
    expect(sortRoutes(rs).map((x) => x.aggregator)).toEqual(['p1', 'p1b', 'p5', 'p9']);
  });
  it('validation d’une ligne : pays, moyen, agregateur, priorite, poids', () => {
    const ok = toDraft({ country: 'CM', method: 'mtn_momo', aggregator: 'nokash', priority: 5 });
    expect(routeProblems(ok)).toEqual([]);
    expect(routeProblems({ ...ok, country: '' })).toEqual([]);
    expect(routeProblems({ ...ok, country: 'cm1', method: 'X', aggregator: '', priority: 0, weight: 101 })).toEqual(['route.error.country', 'route.error.method', 'route.error.aggregator', 'route.error.priority', 'route.error.weight']);
    expect(routeProblems({ ...ok, priority: 1.5, weight: NaN })).toEqual(['route.error.priority', 'route.error.weight']);
  });
  it('aller-retour brouillon : poids 100 et actif par defaut, pays vide = tout pays', () => {
    const d = toDraft({ country: null, method: 'carte', aggregator: 'nokash', priority: 5 });
    expect(d).toMatchObject({ country: '', weight: 100, enabled: true });
    expect(fromDraft(d)).toEqual({ country: null, method: 'carte', aggregator: 'nokash', priority: 5, weight: 100, enabled: true });
  });
  it('code propose a partir du modele, sans collision', () => {
    expect(suggestCode('nokash', [])).toBe('nokash');
    expect(suggestCode('nokash', ['nokash'])).toBe('nokash-2');
    expect(suggestCode('nokash', ['nokash', 'nokash-2'])).toBe('nokash-3');
    expect(suggestCode('Mon Modèle!', [])).toBe('mon-mod-le-');
    expect(suggestCode('', [])).toBe('agregateur');
  });
  it('remboursement manuel : bornes du fragment', () => {
    expect(manualRefundProblems({ reason: 'ok!', ref: 'REF', date: '2026-12-01' }, '2026-12-01')).toEqual({ reason: false, ref: false, date: false, future: false });
    expect(manualRefundProblems({ reason: ' a ', ref: 'ab', date: '1/12/2026' }, '2026-12-01')).toEqual({ reason: true, ref: true, date: true, future: false });
    expect(manualRefundProblems({ reason: 'ok!', ref: 'REF', date: '2026-12-02' }, '2026-12-01').future).toBe(true);
    expect(localToday(new Date(2026, 0, 5))).toBe('2026-01-05');
  });
  it('libelles de couverture lisibles, doublons et messages de regles du contrat 0.6.0', () => {
    expect(coverageLabel('*:mtn_momo')).toBe('Tous les pays · MTN Mobile Money'); // sans pack : repli statique, jamais le code
    expect(coverageLabel('CM:orange_money')).toMatch(/ · Orange Money$/);
    expect(coverageLabel('CM:moyen_inedit')).toMatch(/ · Moyen inedit$/); // moyen inconnu : le code rendu lisible
    expect(coverageLabel('CM:orange_money')).not.toContain('CM');
    const packs = [{ country: 'CM', pack_version: '1', methods: [{ code: 'orange_money', label: 'Orange Money' }] }];
    expect(coverageLabel('CM:orange_money', packs)).toMatch(/ · Orange Money$/); // libelle du pack
    expect(coverageLabel('*:orange_money', packs)).toBe('Tous les pays · Orange Money');
    expect(coverageLabel('ZZZZ:x')).toContain('·'); // code de region inconnu du navigateur : le code est garde
    const d = (c: string, m: string, a: string) => toDraft({ country: c || null, method: m, aggregator: a, priority: 5 });
    expect(duplicateRoutes([d('', 'a', 'x'), d('', 'a', 'y'), d('', 'a', 'x'), d('CM', 'a', 'x')])).toEqual([3]);
    for (const rule of ['PAY-AGG-CODE', 'PAY-REFUND-MANUAL-CONFLICT', 'PAY-AGG-TEST-KIND']) {
      expect(aggregatorError(new ApiError(409, 'CONFLICT', 'brut', undefined, { rule }))).not.toBe('brut');
    }
    // PAY-AGG-CODE-TAKEN n'existe plus : le serveur emet PAY-AGG-CODE
    expect(aggregatorError(new ApiError(409, 'CONFLICT', 'brut', undefined, { rule: 'PAY-AGG-CODE-TAKEN' }))).toBe('brut');
  });
  it('anglais complet : meme jeu de cles et aucune valeur vide', () => {
    expect(Object.keys(AGG_EN).sort()).toEqual(Object.keys(AGG_FR).sort());
    for (const [k, v] of Object.entries(AGG_EN)) expect(v.trim(), k).not.toBe('');
    for (const k of Object.keys(AGG_FR).filter((x) => /^(route|padm\.manual|agg\.create)/.test(x))) {
      // les variables {x} sont les memes dans les deux langues
      expect((AGG_EN[k].match(/\{\w+\}/g) ?? []).sort(), k).toEqual((AGG_FR[k].match(/\{\w+\}/g) ?? []).sort());
    }
  });
});

describe('ecran de routage', () => {
  it('montre la table triee par priorite, les avertissements par code, les reglages et la regle sans repli', async () => {
    openAdmin('/admin/routage');
    const table = await screen.findByRole('table', { name: /routes de paiement par pays/i });
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    // priorite 1 = la plus haute : elle passe en premier, la 2 ensuite
    expect(within(table).getByLabelText('Pays de la route 1')).toHaveValue('');
    expect(within(table).getByLabelText('Moyen de la route 1')).toHaveValue('mtn_momo');
    expect(within(table).getByLabelText('Agrégateur de la route 2')).toHaveValue('orange_direct');
    expect(within(table).getByLabelText('Priorité de la route 2')).toHaveValue('1');
    expect(within(table).getByLabelText('Agrégateur de la route 3')).toHaveValue('nokash');
    expect(within(table).getByLabelText('Priorité de la route 3')).toHaveValue('2');
    expect(screen.getByText('Points à vérifier')).toBeInTheDocument();
    expect(screen.getByText(/Carte bancaire : aucune route utilisable/)).toBeInTheDocument();
    expect(screen.getByText(/l’agrégateur orange_direct est inutilisable|l’agrégateur Orange direct est inutilisable/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Coupure automatique' })).toBeInTheDocument();
    expect(screen.getByText('Fenêtre de mesure (secondes)')).toBeInTheDocument();
    expect(screen.getByText(/Pas de repli automatique/)).toBeInTheDocument();
    expect(screen.getByText(/Chaque changement demande un motif/)).toBeInTheDocument();
    // aucune option de repli : ni case, ni liste, ni champ
    expect(screen.queryByLabelText(/repli|failover|secours|bascule automatique/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /repli|failover/i })).not.toBeInTheDocument();
  });

  it('ajoute une route, valide la saisie, demande un motif, enregistre et recharge', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByRole('table', { name: /routes de paiement par pays/i });
    const save = screen.getByRole('button', { name: 'Enregistrer le routage' });
    expect(save).toBeDisabled(); // rien n'a change
    await user.click(screen.getByRole('button', { name: 'Ajouter une route' }));
    expect(screen.getAllByRole('row')).toHaveLength(5);
    await user.click(save);
    // ligne vide : erreurs claires, pas de dialogue
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(/Route 4 : le moyen est requis/)).toBeInTheDocument();
    expect(within(alert).getByText(/Route 4 : choisissez un agrégateur/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Moyen de la route 4'), 'carte');
    await user.selectOptions(screen.getByLabelText('Agrégateur de la route 4'), 'nokash');
    await user.click(save);
    const dlg = await screen.findByRole('dialog', { name: 'Enregistrer le routage ?' });
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer' }));
    expect(within(dlg).getByText(/au moins 3 caractères/)).toBeInTheDocument();
    await user.type(within(dlg).getByLabelText('Motif'), 'Ouverture de la carte');
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('Routage enregistré.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/Carte bancaire : aucune route utilisable/)).not.toBeInTheDocument());
    expect(screen.getAllByRole('row')).toHaveLength(5);
    expect(screen.getByRole('button', { name: 'Enregistrer le routage' })).toBeDisabled();
  });

  it('un moyen qui ne serait plus couvert demande une confirmation et part tel quel dans accept_uncovered (cles PAYS:moyen)', async () => {
    resetAggregators('fichier');
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByText('Routage du fichier');
    const puts: { accept_uncovered?: string[] }[] = [];
    setTransport((m, u, i) => {
      if (m === 'PUT' && u.endsWith('/admin/payment-routing')) puts.push(JSON.parse(String(i.body)));
      return mockTransport(m, u, i);
    });
    // le fichier sert mtn_momo et orange_money ; la nouvelle table ne couvre que mtn_momo partout
    await user.click(screen.getByRole('button', { name: 'Ajouter une route' }));
    await user.selectOptions(screen.getByLabelText('Moyen de la route 1'), 'mtn_momo');
    await user.selectOptions(screen.getByLabelText('Agrégateur de la route 1'), 'nokash');
    expect(await screen.findByText('Moyens qui ne seraient plus couverts')).toBeInTheDocument();
    expect(screen.getAllByTitle('CM:orange_money').length).toBeGreaterThan(0);
    expect(screen.getAllByTitle('SN:orange_money').length).toBeGreaterThan(0);
    expect(screen.queryByTitle(/^\*:/)).not.toBeInTheDocument(); // jamais « * »
    expect(screen.queryByTitle('CM:mtn_momo')).not.toBeInTheDocument();
    expect(screen.getAllByText(/Orange Money/).length).toBeGreaterThan(0); // libelle du pack, pas le code
    await user.click(screen.getByRole('button', { name: 'Enregistrer le routage' }));
    const dlg = await screen.findByRole('dialog');
    await user.type(within(dlg).getByLabelText('Motif'), 'Premiere table');
    const confirm = within(dlg).getByRole('button', { name: 'Enregistrer' });
    expect(confirm).toBeDisabled();
    await user.click(within(dlg).getByLabelText('Je laisse volontairement ces moyens sans route.'));
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    expect(await screen.findByText('Routage enregistré.')).toBeInTheDocument();
    expect(puts.map((b) => b.accept_uncovered)).toEqual([['CM:orange_money', 'SN:orange_money']]);
    // la table est en base : plus de calcul de couverture ni de tableau du fichier
    expect(screen.queryByText('Routage du fichier')).not.toBeInTheDocument();
  });

  it('le serveur refuse la couverture avec d’autres moyens : case decochee tant que la liste complete n’est pas reconfirmee', async () => {
    resetAggregators('fichier');
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByText('Routage du fichier');
    await user.click(screen.getByRole('button', { name: 'Ajouter une route' }));
    await user.selectOptions(screen.getByLabelText('Pays de la route 1'), 'CM');
    await user.selectOptions(screen.getByLabelText('Moyen de la route 1'), 'mtn_momo');
    await user.selectOptions(screen.getByLabelText('Agrégateur de la route 1'), 'nokash');
    setTransport((m, u, i) =>
      m === 'PUT' && u.endsWith('/admin/payment-routing')
        ? Promise.resolve(json(422, { error: { code: 'BUSINESS_RULE', message: 'Couverture', details: { rule: 'PAY-ROUTE-COVERAGE', uncovered: ['SN:orange_money', 'CM:orange_money', 'SN:wave'] } } }))
        : mockTransport(m, u, i),
    );
    await user.click(screen.getByRole('button', { name: 'Enregistrer le routage' }));
    const dlg = await screen.findByRole('dialog');
    await user.type(within(dlg).getByLabelText('Motif'), 'Essai de couverture');
    await user.click(within(dlg).getByLabelText('Je laisse volontairement ces moyens sans route.'));
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dlg).findByTitle('SN:wave')).toBeInTheDocument();
    expect(within(dlg).getByTitle('SN:orange_money')).toBeInTheDocument();
    expect(within(dlg).getByLabelText('Je laisse volontairement ces moyens sans route.')).not.toBeChecked();
    expect(within(dlg).getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
  });

  it('une modification du brouillon efface l’ancienne liste du serveur : le calcul local reprend', async () => {
    resetAggregators('fichier');
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByText('Routage du fichier');
    await user.click(screen.getByRole('button', { name: 'Ajouter une route' }));
    await user.selectOptions(screen.getByLabelText('Moyen de la route 1'), 'mtn_momo');
    await user.selectOptions(screen.getByLabelText('Agrégateur de la route 1'), 'nokash');
    setTransport((m, u, i) =>
      m === 'PUT' && u.endsWith('/admin/payment-routing')
        ? Promise.resolve(json(422, { error: { code: 'BUSINESS_RULE', message: 'Couverture', details: { rule: 'PAY-ROUTE-COVERAGE', uncovered: ['SN:wave'] } } }))
        : mockTransport(m, u, i),
    );
    await user.click(screen.getByRole('button', { name: 'Enregistrer le routage' }));
    const dlg = await screen.findByRole('dialog');
    await user.type(within(dlg).getByLabelText('Motif'), 'Essai');
    await user.click(within(dlg).getByLabelText('Je laisse volontairement ces moyens sans route.'));
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer' }));
    await within(dlg).findByTitle('SN:wave');
    await user.click(within(dlg).getByRole('button', { name: 'Annuler' }));
    expect(screen.getAllByTitle('SN:wave').length).toBeGreaterThan(0); // liste du serveur affichee
    await user.selectOptions(screen.getByLabelText('Priorité de la route 1'), '6'); // le brouillon change
    expect(screen.queryByTitle('SN:wave')).not.toBeInTheDocument();
    expect(screen.getAllByTitle('CM:orange_money').length).toBeGreaterThan(0); // calcul local
  });

  it('table modifiee par un autre administrateur : refus a l’enregistrement, la table est rechargee et la ligne ajoutee disparait', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: 'Ajouter une route' }));
    await user.selectOptions(screen.getByLabelText('Moyen de la route 4'), 'carte');
    await user.selectOptions(screen.getByLabelText('Agrégateur de la route 4'), 'nokash');
    expect(screen.getAllByRole('row')).toHaveLength(5);
    bumpRouting(); // un autre administrateur a change la table : la generation du serveur n'est plus celle du brouillon
    await user.click(screen.getByRole('button', { name: 'Enregistrer le routage' }));
    const dlg = await screen.findByRole('dialog');
    await user.type(within(dlg).getByLabelText('Motif'), 'Essai concurrent');
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText(/La table a changé entre-temps/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(3)); // ligne 4 disparue, table du serveur (2 routes)
    expect(screen.queryByLabelText('Moyen de la route 4')).not.toBeInTheDocument();
  });

  it('un brouillon modifie est garde quand la vue change (arret global, actualiser) et dit pourquoi', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: 'Ajouter une route' }));
    await user.selectOptions(screen.getByLabelText('Moyen de la route 4'), 'carte');
    // arret global : la generation change, pas les routes
    await user.click(screen.getByRole('button', { name: 'Arrêt global' }));
    const dlg = await screen.findByRole('dialog');
    await user.type(within(dlg).getByLabelText('Motif'), 'Incident');
    await user.click(within(dlg).getByRole('button', { name: 'Arrêter tous les paiements' }));
    await screen.findByText('Paiements arrêtés.');
    expect(screen.getAllByRole('row')).toHaveLength(5);
    expect(screen.getByLabelText('Moyen de la route 4')).toHaveValue('carte');
    // un autre administrateur change la table, puis « Actualiser » : brouillon garde et avis
    bumpRouting();
    await user.click(screen.getByRole('button', { name: 'Actualiser' }));
    expect(await screen.findByText('La table a changé, vos changements sont gardés.')).toBeInTheDocument();
    expect(screen.getByLabelText('Moyen de la route 4')).toHaveValue('carte');
    // « Annuler les changements » repart du serveur et efface l'avis
    await user.click(screen.getByRole('button', { name: 'Annuler les changements' }));
    expect(screen.queryByText('La table a changé, vos changements sont gardés.')).not.toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(3);
  });

  it('route en double : refusee avant l’envoi', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: 'Ajouter une route' }));
    await user.selectOptions(screen.getByLabelText('Pays de la route 4'), 'CM');
    await user.selectOptions(screen.getByLabelText('Moyen de la route 4'), 'orange_money');
    await user.selectOptions(screen.getByLabelText('Agrégateur de la route 4'), 'nokash');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le routage' }));
    expect(await screen.findByText(/Route 4 : la même route .* existe déjà/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('valeurs inconnues de l’API : texte de repli, jamais une cle brute (fr et en)', async () => {
    const odd: Transport = (m, u, i) => {
      if (m === 'GET' && u.endsWith('/admin/payment-routing')) return Promise.resolve(json(200, { source: 'inedite', generation: 1, routes: [], settings: {}, halted: null }));
      if (m === 'GET' && u.endsWith('/admin/payment-aggregators')) {
        return Promise.resolve(json(200, { data: [{ code: 'x', label: 'Xagg', source: 'admin', state: 'actif', mode: 'futur', methods: [], routed_for: [], is_default: false, health: { breaker: 'ferme' }, unavailable: { reason: 'raison_future' } }] }));
      }
      return mockTransport(m, u, i);
    };
    for (const loc of ['fr', 'en'] as const) {
      setLocale(loc);
      setTransport(odd);
      const { unmount } = openAdmin('/admin/agregateurs');
      await screen.findByText('Xagg');
      expect(document.body.textContent).toContain(loc === 'fr' ? 'Raison non reconnue, voir le journal.' : 'Unrecognised reason, see the journal.');
      expect(document.body.textContent).toContain(loc === 'fr' ? 'Mode non reconnu' : 'Unrecognised mode');
      expect(document.body.textContent).not.toMatch(/agg\.(unavailable|mode)\./);
      unmount();
      const r = openAdmin('/admin/routage');
      await screen.findByText(loc === 'fr' ? 'Origine de la table non reconnue.' : 'Unrecognised origin of the table.');
      expect(document.body.textContent).not.toMatch(/route\.source\./);
      r.unmount();
    }
  });

  it('etat, statut, sante et origine inconnus : texte de repli', async () => {
    const agg = { id: 'x', code: 'x', label: 'Xagg', source: 'ailleurs', state: 'etat_futur', mode: null, methods: [], routed_for: [], is_default: false, health: { breaker: 'sante_future' }, callback_urls: {}, hosts: [], secrets: [], params: {} };
    setTransport((m, u, i) => {
      if (m === 'GET' && u.endsWith('/admin/payment-aggregators/x')) return Promise.resolve(json(200, agg));
      if (m === 'GET' && u.endsWith('/admin/payment-aggregators/x/versions')) return Promise.resolve(json(200, { data: [{ version: 1, state: 'statut_futur', sha256: 'a', created_at: new Date().toISOString(), created_by: 'u' }] }));
      return mockTransport(m, u, i);
    });
    openAdmin('/admin/agregateurs/x');
    await screen.findByRole('heading', { name: /secrets/i });
    for (const txt of ['État non reconnu', 'Santé non reconnue', 'origine non reconnue', 'Statut non reconnu']) expect(document.body.textContent).toContain(txt);
    expect(document.body.textContent?.match(/agg\.(state|vstate|health|source)\.\w+/g) ?? []).toEqual([]);
  });

  it('la raison rechargement_echoue du contrat a un texte', async () => {
    expect(t('agg.unavailable.rechargement_echoue')).toBe('rechargement en échec');
    setLocale('en');
    expect(t('agg.unavailable.rechargement_echoue')).not.toBe('agg.unavailable.rechargement_echoue');
  });

  it('annuler les changements remet la table du serveur', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: 'Retirer la route 3' }));
    expect(screen.getAllByRole('row')).toHaveLength(3);
    await user.click(screen.getByRole('button', { name: 'Annuler les changements' }));
    expect(screen.getAllByRole('row')).toHaveLength(4);
  });

  it('modifier priorite, poids, activation et pays d’une route', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByRole('table', { name: /routes de paiement par pays/i });
    const puts: { routes: Record<string, unknown>[] }[] = [];
    setTransport((m, u, i) => {
      if (m === 'PUT' && u.endsWith('/admin/payment-routing')) puts.push(JSON.parse(String(i.body)));
      return mockTransport(m, u, i);
    });
    // ligne 3 : nokash, Cameroun, orange_money, priorite 2
    await user.selectOptions(screen.getByLabelText('Priorité de la route 3'), '7');
    const w = screen.getByLabelText('Poids de la route 3');
    await user.clear(w);
    await user.type(w, '40');
    await user.click(screen.getByLabelText('Route 3 active'));
    await user.selectOptions(screen.getByLabelText('Pays de la route 3'), 'SN'); // orange_money existe aussi dans le pack du Senegal
    expect(screen.getByLabelText('Moyen de la route 3')).toHaveValue('orange_money');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le routage' }));
    const dlg = await screen.findByRole('dialog');
    await user.type(within(dlg).getByLabelText('Motif'), 'Reglage fin');
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('Routage enregistré.')).toBeInTheDocument();
    expect(puts[0].routes).toContainEqual({ country: 'SN', method: 'orange_money', aggregator: 'nokash', priority: 7, weight: 40, enabled: false });
  });

  it('changer le pays retire un moyen que le pack du nouveau pays ne propose pas', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByRole('table', { name: /routes de paiement par pays/i });
    expect(screen.getByLabelText('Moyen de la route 1')).toHaveValue('mtn_momo');
    await user.selectOptions(screen.getByLabelText('Pays de la route 1'), 'SN'); // pas de mtn_momo au Senegal
    expect(screen.getByLabelText('Moyen de la route 1')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le routage' }));
    expect(await screen.findByText(/Route 1 : le moyen est requis/)).toBeInTheDocument();
  });

  it('chargement, erreur avec reessai et table vide', async () => {
    setTransport(failingTransport);
    const { unmount } = openAdmin('/admin/routage');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Réessayer/ })).toBeInTheDocument();
    unmount();
    setTransport((m, u, i) =>
      u.endsWith('/admin/payment-routing') && m === 'GET'
        ? Promise.resolve(json(200, { source: 'aucune', generation: 0, routes: [], settings: {}, halted: null }))
        : mockTransport(m, u, i),
    );
    openAdmin('/admin/routage');
    expect(await screen.findByText('Aucune route')).toBeInTheDocument();
    expect(screen.getByText('Aucune table de routage pour le moment.')).toBeInTheDocument();
    expect(screen.queryByText('Moyens sans route')).not.toBeInTheDocument();
  });

  it('la table lue dans le fichier est signalee', async () => {
    setTransport((m, u, i) =>
      u.endsWith('/admin/payment-routing') && m === 'GET'
        ? Promise.resolve(json(200, { source: 'fichier', generation: 0, routes: [{ method: 'carte', aggregator: 'nokash', priority: 5 }], settings: {}, halted: null }))
        : mockTransport(m, u, i),
    );
    openAdmin('/admin/routage');
    expect(await screen.findByText(/lue dans la configuration du serveur/)).toBeInTheDocument();
    expect(screen.getAllByText('—').length).toBeGreaterThan(0); // reglages absents
  });
});

describe('arret global', () => {
  it('motif obligatoire, bandeau d’arret avec motif, puis reprise', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await user.click(await screen.findByRole('button', { name: 'Arrêt global' }));
    const dlg = await screen.findByRole('dialog', { name: 'Arrêter tous les paiements ?' });
    await user.click(within(dlg).getByRole('button', { name: 'Arrêter tous les paiements' }));
    expect(within(dlg).getByText(/au moins 3 caractères/)).toBeInTheDocument();
    await user.type(within(dlg).getByLabelText('Motif'), 'Incident chez l’agrégateur');
    await user.click(within(dlg).getByRole('button', { name: 'Arrêter tous les paiements' }));
    expect(await screen.findByText('Paiements arrêtés.')).toBeInTheDocument();
    expect(screen.getByText('Les nouveaux paiements sont arrêtés pour tous les agrégateurs.')).toBeInTheDocument();
    expect(screen.getByText(/Motif : Incident chez l’agrégateur/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reprendre les paiements' }));
    const d2 = await screen.findByRole('dialog', { name: 'Reprendre les paiements ?' });
    await user.type(within(d2).getByLabelText('Motif'), 'Retour à la normale');
    await user.click(within(d2).getByRole('button', { name: 'Reprendre' }));
    expect(await screen.findByText('Paiements repris.')).toBeInTheDocument();
    expect(screen.getByText('Les nouveaux paiements passent normalement.')).toBeInTheDocument();
  });

  it('refus du serveur : message de la regle dans le dialogue', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await user.click(await screen.findByRole('button', { name: 'Arrêt global' }));
    setTransport((m, u, i) => (u.endsWith('/payment-routing/halt') ? Promise.resolve(json(403, { error: { code: 'FORBIDDEN', message: 'Réservé' } })) : mockTransport(m, u, i)));
    const dlg = await screen.findByRole('dialog');
    await user.type(within(dlg).getByLabelText('Motif'), 'Essai refusé');
    await user.click(within(dlg).getByRole('button', { name: 'Arrêter tous les paiements' }));
    expect(await within(dlg).findByText('Réservé')).toBeInTheDocument();
  });

  it('suspension d’un agregateur : toujours depuis la liste, avec motif', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/agregateurs');
    await user.click(await screen.findByRole('button', { name: /Arrêt d’urgence : NOKASH/ }));
    const dlg = await screen.findByRole('dialog');
    await user.type(within(dlg).getByLabelText('Motif'), 'Suspension de test');
    await user.click(within(dlg).getByRole('button', { name: 'Arrêter les paiements' }));
    expect(await screen.findByText('Agrégateur arrêté.')).toBeInTheDocument();
  });
});

describe('creation depuis un modele', () => {
  it('modele, nom, code propose, parametres requis, secrets listes sans champ, puis fiche du brouillon', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/agregateurs');
    await user.click(await screen.findByRole('button', { name: 'Nouvel agrégateur' }));
    const dlg = await screen.findByRole('dialog', { name: 'Nouvel agrégateur' });
    await user.click(within(dlg).getByRole('button', { name: 'Créer le brouillon' }));
    expect(await within(dlg).findByText('Choisissez un modèle.')).toBeInTheDocument();
    await user.selectOptions(await within(dlg).findByLabelText('Modèle'), 'nokash');
    expect(within(dlg).getByLabelText('Nom affiché')).toHaveValue('NOKASH');
    expect(within(dlg).getByLabelText('Code')).toHaveValue('nokash-2'); // nokash existe deja
    expect(within(dlg).getByText(/Moyens : MTN Mobile Money, Orange Money, Carte bancaire/)).toBeInTheDocument();
    expect(within(dlg).getByText(/Une adresse IP sortante fixe/)).toBeInTheDocument();
    // les secrets ne sont pas saisis ici : listes seulement
    expect(within(dlg).getByText('Secrets à définir après la création')).toBeInTheDocument();
    expect(within(dlg).getByText(/NOKASH_I_SPACE_KEY/)).toBeInTheDocument();
    expect(within(dlg).queryByLabelText(/Clé de l’espace/)).not.toBeInTheDocument();
    expect(within(dlg).queryByDisplayValue(/secret/i)).not.toBeInTheDocument();
    await user.click(within(dlg).getByRole('button', { name: 'Créer le brouillon' }));
    expect(await within(dlg).findByText('Ce champ est requis.')).toBeInTheDocument();
    await user.type(within(dlg).getByLabelText(/Identifiant marchand/), 'recallfarm');
    await user.click(within(dlg).getByRole('button', { name: 'Créer le brouillon' }));
    expect(await screen.findByRole('heading', { name: /secrets/i })).toBeInTheDocument();
    expect(screen.getByText('nokash-2')).toBeInTheDocument();
    expect(screen.getByText('Brouillon créé.')).toBeInTheDocument();
  });

  it('code invalide et nom trop court : erreurs de champ', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/agregateurs');
    await user.click(await screen.findByRole('button', { name: 'Nouvel agrégateur' }));
    const dlg = await screen.findByRole('dialog');
    await user.selectOptions(await within(dlg).findByLabelText('Modèle'), 'nokash');
    await user.clear(within(dlg).getByLabelText('Code'));
    await user.type(within(dlg).getByLabelText('Code'), 'Code Invalide');
    await user.clear(within(dlg).getByLabelText('Nom affiché'));
    await user.type(within(dlg).getByLabelText('Nom affiché'), 'a');
    await user.click(within(dlg).getByRole('button', { name: 'Créer le brouillon' }));
    expect(within(dlg).getByText('Le code ne respecte pas le format.')).toBeInTheDocument();
    expect(within(dlg).getByText('Le nom doit faire entre 2 et 80 caractères.')).toBeInTheDocument();
  });

  it('code deja pris cote serveur : message de la regle', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/agregateurs');
    await user.click(await screen.findByRole('button', { name: 'Nouvel agrégateur' }));
    const dlg = await screen.findByRole('dialog');
    await user.selectOptions(await within(dlg).findByLabelText('Modèle'), 'nokash');
    await user.type(within(dlg).getByLabelText(/Identifiant marchand/), 'rf');
    // le serveur voit un code que la liste ne montrait pas
    setTransport((m, u, i) =>
      m === 'POST' && u.endsWith('/admin/payment-aggregators') ? Promise.resolve(json(409, { error: { code: 'CONFLICT', message: 'Pris', details: { rule: 'PAY-AGG-CODE', reason: 'base' } } })) : mockTransport(m, u, i),
    );
    await user.click(within(dlg).getByRole('button', { name: 'Créer le brouillon' }));
    expect(await within(dlg).findByText(/déjà pris par un agrégateur de la base/)).toBeInTheDocument();
  });

  it('chargement des modeles annonce a l’ecran, puis le choix apparait', async () => {
    const user = userEvent.setup();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    setTransport(async (m, u, i) => {
      if (u.endsWith('/admin/payment-templates')) await gate;
      return mockTransport(m, u, i);
    });
    openAdmin('/admin/agregateurs');
    await user.click(await screen.findByRole('button', { name: 'Nouvel agrégateur' }));
    const dlg = await screen.findByRole('dialog');
    expect(within(dlg).getByText('Chargement des modèles…')).toBeInTheDocument();
    release();
    expect(await within(dlg).findByLabelText('Modèle')).toBeInTheDocument();
  });

  it('erreur de code renvoyee par le serveur : affichee une seule fois', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/agregateurs');
    await user.click(await screen.findByRole('button', { name: 'Nouvel agrégateur' }));
    const dlg = await screen.findByRole('dialog');
    await user.selectOptions(await within(dlg).findByLabelText('Modèle'), 'nokash');
    await user.type(within(dlg).getByLabelText(/Identifiant marchand/), 'rf');
    setTransport((m, u, i) =>
      m === 'POST' && u.endsWith('/admin/payment-aggregators') ? Promise.resolve(json(422, { error: { code: 'VALIDATION_ERROR', message: 'Invalide', fields: { code: 'Code déjà réservé' } } })) : mockTransport(m, u, i),
    );
    await user.click(within(dlg).getByRole('button', { name: 'Créer le brouillon' }));
    await within(dlg).findByText('Code déjà réservé');
    expect(within(dlg).getAllByText(/Code déjà réservé/)).toHaveLength(1);
  });

  it('bouton Creer desactive quand les modeles sont en erreur ou absents', async () => {
    const user = userEvent.setup();
    setTransport((m, u, i) => (u.endsWith('/admin/payment-templates') ? Promise.resolve(json(200, { data: [] })) : mockTransport(m, u, i)));
    openAdmin('/admin/agregateurs');
    await user.click(await screen.findByRole('button', { name: 'Nouvel agrégateur' }));
    await screen.findByText('Aucun modèle');
    expect(screen.getByRole('button', { name: 'Créer le brouillon' })).toBeDisabled();
  });

  it('erreur du serveur sur les modeles : reessai ; liste vide : message', async () => {
    const user = userEvent.setup();
    setTransport((m, u, i) => (u.endsWith('/admin/payment-templates') ? Promise.resolve(json(500, { code: 'SRV', message: 'Panne' })) : mockTransport(m, u, i)));
    const { unmount } = openAdmin('/admin/agregateurs');
    await user.click(await screen.findByRole('button', { name: 'Nouvel agrégateur' }));
    const dlg = await screen.findByRole('dialog');
    expect(await within(dlg).findByRole('button', { name: /Réessayer/ })).toBeInTheDocument();
    unmount();
    setTransport((m, u, i) => (u.endsWith('/admin/payment-templates') ? Promise.resolve(json(200, { data: [] })) : mockTransport(m, u, i)));
    openAdmin('/admin/agregateurs');
    await user.click(await screen.findByRole('button', { name: 'Nouvel agrégateur' }));
    expect(await screen.findByText('Aucun modèle')).toBeInTheDocument();
  });
});

describe('remboursement manuel (fiche d’un paiement)', () => {
  async function openConfirmed() {
    const user = userEvent.setup();
    openAdmin('/admin/paiements');
    await user.selectOptions(await screen.findByLabelText('Statut'), 'confirme');
    await user.click(await screen.findByRole('button', { name: /Détails du paiement/ }));
    return { user, detail: await screen.findByRole('dialog') };
  }

  it('absent pour un paiement non confirme', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/paiements');
    await user.selectOptions(await screen.findByLabelText('Statut'), 'echoue');
    await user.click(await screen.findByRole('button', { name: /Détails du paiement/ }));
    const dlg = await screen.findByRole('dialog');
    expect(within(dlg).queryByRole('button', { name: 'Remboursement manuel' })).not.toBeInTheDocument();
  });

  it('champs requis, puis enregistrement : le paiement passe a Rembourse', async () => {
    const { user, detail } = await openConfirmed();
    await user.click(within(detail).getByRole('button', { name: 'Remboursement manuel' }));
    const dlg = await screen.findByRole('dialog', { name: 'Remboursement manuel' });
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer le remboursement' }));
    expect(within(dlg).getByText('La référence doit faire au moins 3 caractères.')).toBeInTheDocument();
    expect(within(dlg).getByText('Indiquez la date du versement.')).toBeInTheDocument();
    expect(within(dlg).getByText('Le motif doit faire au moins 3 caractères.')).toBeInTheDocument();
    await user.type(within(dlg).getByLabelText('Référence du versement'), 'NK-REF-001');
    await user.type(within(dlg).getByLabelText('Date du versement'), '2026-12-01');
    await user.type(within(dlg).getByLabelText('Motif'), 'Double paiement');
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer le remboursement' }));
    expect(await screen.findByText('Remboursement enregistré.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.selectOptions(screen.getByLabelText('Statut'), 'rembourse');
    expect((await screen.findAllByRole('button', { name: /Détails du paiement/ })).length).toBeGreaterThan(1);
  });

  it('date du jour en borne haute, date future refusee', async () => {
    const { user, detail } = await openConfirmed();
    await user.click(within(detail).getByRole('button', { name: 'Remboursement manuel' }));
    const dlg = await screen.findByRole('dialog', { name: 'Remboursement manuel' });
    const date = within(dlg).getByLabelText('Date du versement');
    expect(date).toHaveAttribute('max', localToday());
    await user.type(within(dlg).getByLabelText('Référence du versement'), 'NK-REF-F');
    await user.type(within(dlg).getByLabelText('Motif'), 'Test');
    await user.type(date, '2999-01-01');
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer le remboursement' }));
    expect(await within(dlg).findByText('La date ne peut pas être dans le futur.')).toBeInTheDocument();
  });

  it('double clic : un seul envoi', async () => {
    const { user, detail } = await openConfirmed();
    await user.click(within(detail).getByRole('button', { name: 'Remboursement manuel' }));
    const dlg = await screen.findByRole('dialog', { name: 'Remboursement manuel' });
    await user.type(within(dlg).getByLabelText('Référence du versement'), 'NK-REF-D');
    await user.type(within(dlg).getByLabelText('Date du versement'), '2026-12-01');
    await user.type(within(dlg).getByLabelText('Motif'), 'Double clic');
    let posts = 0;
    setTransport((m, u, i) => {
      if (m === 'POST' && u.endsWith('/manual-refund')) posts++;
      return mockTransport(m, u, i);
    });
    const btn = within(dlg).getByRole('button', { name: 'Enregistrer le remboursement' });
    await user.dblClick(btn);
    await screen.findByText('Remboursement enregistré.');
    expect(posts).toBe(1);
  });

  it('erreurs du serveur par champ : texte rattache au champ, sans nom technique', async () => {
    const { user, detail } = await openConfirmed();
    await user.click(within(detail).getByRole('button', { name: 'Remboursement manuel' }));
    const dlg = await screen.findByRole('dialog', { name: 'Remboursement manuel' });
    setTransport((m, u, i) =>
      u.endsWith('/manual-refund') ? Promise.resolve(json(422, { error: { code: 'VALIDATION_ERROR', message: 'Champs invalides.', fields: { external_ref: 'Référence déjà utilisée', refunded_on: 'Date hors période' } } })) : mockTransport(m, u, i),
    );
    await user.type(within(dlg).getByLabelText('Référence du versement'), 'NK-REF-X');
    await user.type(within(dlg).getByLabelText('Date du versement'), '2026-12-01');
    await user.type(within(dlg).getByLabelText('Motif'), 'Erreur de champ');
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer le remboursement' }));
    expect(await within(dlg).findByText('Référence déjà utilisée')).toBeInTheDocument();
    expect(within(dlg).getByText('Date hors période')).toBeInTheDocument();
    expect(within(dlg).getByLabelText('Référence du versement')).toHaveAttribute('aria-invalid', 'true');
    expect(dlg.textContent).not.toMatch(/external_ref|refunded_on/);
  });

  it('409 deja rembourse : message de la regle et liste des paiements rechargee', async () => {
    const { user, detail } = await openConfirmed();
    await user.click(within(detail).getByRole('button', { name: 'Remboursement manuel' }));
    const dlg = await screen.findByRole('dialog', { name: 'Remboursement manuel' });
    let lists = 0;
    setTransport((m, u, i) => {
      if (m === 'GET' && /\/admin\/payments(\?|$)/.test(u)) lists++;
      return u.endsWith('/manual-refund') ? Promise.resolve(json(409, { error: { code: 'CONFLICT', message: 'brut', details: { rule: 'PAY-REFUND-MANUAL-CONFLICT' } } })) : mockTransport(m, u, i);
    });
    await user.type(within(dlg).getByLabelText('Référence du versement'), 'NK-REF-Y');
    await user.type(within(dlg).getByLabelText('Date du versement'), '2026-12-01');
    await user.type(within(dlg).getByLabelText('Motif'), 'Conflit');
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer le remboursement' }));
    expect(await screen.findByText('Ce paiement est déjà remboursé.')).toBeInTheDocument();
    // la fiche ouverte se ferme (elle ne garde pas « Confirmé ») et la liste est rechargee
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(lists).toBeGreaterThan(0));
  });

  it('refus du serveur (statut change) : message de la regle, fiche fermee', async () => {
    const { user, detail } = await openConfirmed();
    await user.click(within(detail).getByRole('button', { name: 'Remboursement manuel' }));
    const dlg = await screen.findByRole('dialog', { name: 'Remboursement manuel' });
    setTransport((m, u, i) =>
      u.endsWith('/manual-refund') ? Promise.resolve(json(422, { error: { code: 'BUSINESS_RULE', message: 'Statut', details: { rule: 'PAY-REFUND-STATUS' } } })) : mockTransport(m, u, i),
    );
    await user.type(within(dlg).getByLabelText('Référence du versement'), 'NK-REF-002');
    await user.type(within(dlg).getByLabelText('Date du versement'), '2026-12-02');
    await user.type(within(dlg).getByLabelText('Motif'), 'Erreur');
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer le remboursement' }));
    // le statut a change cote serveur : message, fiche fermee, liste rechargee (la fiche ne garde pas « Confirmé »)
    expect(await screen.findByText('Seul un paiement confirmé peut être remboursé.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('.btn-danger bloque : les autres usages restent intacts', () => {
  it('remboursement, arret d’urgence et dialogue a motif gardent un bouton actif, sans aria-disabled', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/paiements');
    await user.selectOptions(await screen.findByLabelText('Statut'), 'confirme');
    await user.click(await screen.findByRole('button', { name: /Détails du paiement/ }));
    const refund = await screen.findByRole('button', { name: 'Rembourser' });
    expect(refund).toHaveClass('btn-danger');
    expect(refund).toBeEnabled();
    expect(refund).not.toHaveAttribute('aria-disabled');
    await user.click(refund);
    const confirm = await screen.findByRole('button', { name: 'Confirmer le remboursement' });
    expect(confirm).toHaveClass('btn-danger');
    expect(confirm).toBeEnabled();
  });
});

describe('anglais', () => {
  it('routage, creation et remboursement manuel s’affichent en anglais sans cle brute', async () => {
    setLocale('en');
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    expect(await screen.findByRole('table', { name: 'Payment routes by country and method' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Global stop' })).toBeInTheDocument();
    expect(screen.getByText(/No automatic fallback/)).toBeInTheDocument();
    expect(screen.getByText('Points to check')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\broute\.[a-z]+\.[a-z_]+\b/);
    expect(t('padm.manual')).toBe('Manual refund');
    await user.click(screen.getByRole('button', { name: 'Global stop' }));
    expect(await screen.findByRole('dialog', { name: 'Stop all payments?' })).toBeInTheDocument();
  });
});

describe('accessibilite (axe-core, aucune violation serieuse)', () => {
  it('routage : table, avertissements, brouillon avec ligne vide et erreurs', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByRole('table');
    await expectNoSeriousViolations();
    await user.click(screen.getByRole('button', { name: 'Ajouter une route' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer le routage' }));
    await screen.findByRole('alert');
    await expectNoSeriousViolations();
  });
  it('routage : dialogue d’enregistrement avec confirmation de couverture, dialogue d’arret global', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: 'Retirer la route 1' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer le routage' }));
    await screen.findByRole('dialog');
    await expectNoSeriousViolations();
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    await user.click(screen.getByRole('button', { name: 'Arrêt global' }));
    await screen.findByRole('dialog', { name: 'Arrêter tous les paiements ?' });
    await expectNoSeriousViolations();
  });
  it('routage en lecture seule (ops) et en arret global', async () => {
    setTransport(asRoles(['ops']));
    const { unmount } = openAdmin('/admin/routage');
    await screen.findByRole('table');
    await expectNoSeriousViolations();
    unmount();
    setTransport(mockTransport);
    const user = userEvent.setup();
    openAdmin('/admin/routage');
    await user.click(await screen.findByRole('button', { name: 'Arrêt global' }));
    const dlg = await screen.findByRole('dialog');
    await user.type(within(dlg).getByLabelText('Motif'), 'Arrêt pour contrôle');
    await user.click(within(dlg).getByRole('button', { name: 'Arrêter tous les paiements' }));
    await screen.findByText('Paiements arrêtés.');
    await expectNoSeriousViolations();
  });
  it('liste des agregateurs, creation depuis un modele, fiche', async () => {
    const user = userEvent.setup();
    const { unmount } = openAdmin('/admin/agregateurs');
    await screen.findByRole('table');
    await expectNoSeriousViolations();
    await user.click(screen.getByRole('button', { name: 'Nouvel agrégateur' }));
    const dlg = await screen.findByRole('dialog');
    await user.selectOptions(await within(dlg).findByLabelText('Modèle'), 'nokash');
    await user.click(within(dlg).getByRole('button', { name: 'Créer le brouillon' }));
    await within(dlg).findByText('Ce champ est requis.');
    await expectNoSeriousViolations();
    unmount();
    openAdmin('/admin/agregateurs/nokash');
    await screen.findByRole('heading', { name: /secrets/i });
    await expectNoSeriousViolations();
  });
  it('remboursement manuel (erreurs de champs) et fiche de paiement', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/paiements');
    await user.selectOptions(await screen.findByLabelText('Statut'), 'confirme');
    await user.click(await screen.findByRole('button', { name: /Détails du paiement/ }));
    const detail = await screen.findByRole('dialog');
    await expectNoSeriousViolations();
    await user.click(within(detail).getByRole('button', { name: 'Remboursement manuel' }));
    const dlg = await screen.findByRole('dialog', { name: 'Remboursement manuel' });
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer le remboursement' }));
    await within(dlg).findByText('Indiquez la date du versement.');
    await expectNoSeriousViolations();
  });
  it('versions, tests et journal d’une fiche (pages deja livrees) et fiche suspendue', async () => {
    openAdmin('/admin/agregateurs/orange_direct');
    await screen.findByRole('heading', { name: /secrets/i });
    await expectNoSeriousViolations();
  });
});
