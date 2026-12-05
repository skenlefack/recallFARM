import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setTransport, type Transport } from '../api/client';
import { resetAggregators } from '../mocks/aggregators';
import { mockTransport } from '../mocks/server';
import { expectNoSeriousViolations } from '../test/a11y';
import { failingTransport, login, logout, openAdmin } from './testkit';
import { isSelfReview } from './aggregators/VersionsCard';
import { canPaidTest, resultText, singleCountry, stepText, suggestedCurrency } from './aggregators/TestsCard';
import { actionLabel } from './aggregators/JournalCard';
import { AGG_EN, AGG_FR } from './aggregators/i18n';
import { aggregatorError } from './aggregators/common';
import { ApiError } from '../api/client';
import { aggregatorRights } from './aggregators/common';
import { t } from '../lib/i18n';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  resetAggregators();
  login('u-super');
});
afterEach(() => logout());

async function openDetail(code: string, user = 'u-super') {
  login(user);
  openAdmin(`/admin/agregateurs/${code}`);
  await screen.findByRole('heading', { name: /secrets/i });
}

describe('droits et fonctions pures', () => {
  it('platform_admin ecrit, ops lit et teste, les autres n’ont rien', () => {
    const me = (r: string[]) => ({ platform_roles: r }) as never;
    expect(aggregatorRights(me(['platform_admin']))).toEqual({ read: true, write: true, test: true });
    expect(aggregatorRights(me(['ops']))).toEqual({ read: true, write: false, test: true });
    expect(aggregatorRights(me(['support']))).toEqual({ read: false, write: false, test: false });
    expect(aggregatorRights(undefined).read).toBe(false);
  });
  it('quatre yeux : l’auteur, un editeur ou l’auteur d’un secret en attente ne peuvent pas approuver', () => {
    const v = { created_by: 'a', editors: ['a', 'b'] };
    expect(isSelfReview(v, 'a', [])).toBe(true);
    expect(isSelfReview(v, 'b', [])).toBe(true);
    expect(isSelfReview(v, 'c', [{ pending_generation: 2, set_by: 'c' }])).toBe(true);
    expect(isSelfReview(v, 'c', [{ pending_generation: null, set_by: 'c' }])).toBe(false);
    expect(isSelfReview(v, 'c', [])).toBe(false);
    expect(isSelfReview(v, undefined, [])).toBe(true);
  });
  it('le test payant demande une version approuvee ou active', () => {
    expect(['brouillon', 'soumise', 'approuvee', 'active', 'retiree', undefined].map(canPaidTest)).toEqual([false, false, true, true, false, false]);
  });
  it('textes d’etapes et de resultats, sans message de l’agregateur', () => {
    expect(stepText({ name: 'probe', ok: true, http_status: 200, outcome: 'accepte', latency_ms: 12 })).toBe('Connexion réussie (12 ms)');
    expect(stepText({ name: 'pre', ok: false, error: 'delai' })).toBe('Vérifications échouées (délai dépassé)');
    expect(stepText({ name: 'x', ok: true })).toBe('Étape « x » réussie');
    expect(stepText({ name: 'initiate', ok: false, http_status: 503, outcome: 'indisponible', latency_ms: 900 })).toBe('Paiement refusé (indisponible, HTTP 503, 900 ms)'); // la cause n'apparait qu'en cas d'echec
    const r = { kind: 'solde', version: 3, passed: false } as never;
    expect(resultText(r)).toBe('Test échoué : Solde (version 3).');
  });
  it('messages de regle PAY-* connus, sinon message du serveur', () => {
    expect(aggregatorError(new ApiError(422, 'BUSINESS_RULE', 'brut', undefined, { rule: 'PAY-AGG-4YEUX' }))).toMatch(/autre personne/);
    expect(aggregatorError(new ApiError(422, 'BUSINESS_RULE', 'brut', undefined, { rule: 'PAY-INCONNUE' }))).toBe('brut');
    expect(aggregatorError(new Error('oups'))).toBe('oups');
  });
  it('anglais prepare par cles : repli sur le francais', () => {
    expect(t('agg.title')).toBe('Agrégateurs de paiement');
  });
});

describe('liste des agregateurs', () => {
  it('montre etat, sante, defaut, moyens, versions et le bandeau d’indisponibilite', async () => {
    openAdmin('/admin/agregateurs');
    const table = await screen.findByRole('table', { name: /agrégateurs de paiement/i });
    const nokash = within(table).getByRole('row', { name: /NOKASH/ });
    expect(within(nokash).getByText('Actif')).toBeInTheDocument();
    expect(within(nokash).getByText('Par défaut')).toBeInTheDocument();
    expect(within(nokash).getByText('En bonne santé')).toBeInTheDocument();
    expect(within(nokash).getByText(/MTN Mobile Money, Orange Money, Carte bancaire/)).toBeInTheDocument();
    expect(within(nokash).getByText('v2 active')).toBeInTheDocument();
    expect(within(nokash).getByText('v3 en cours')).toBeInTheDocument();
    expect(within(nokash).getByText('Remplace le connecteur du fichier')).toBeInTheDocument();
    const orange = within(table).getByRole('row', { name: /Orange direct/ });
    expect(within(orange).getByText('Suspendu')).toBeInTheDocument();
    expect(within(orange).getByText(/Coupé/)).toBeInTheDocument();
    expect(within(orange).getByText(/secret illisible/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/1 agrégateur\(s\) inutilisable/);
    expect(await screen.findByText('4 agrégateurs')).toBeInTheDocument(); // 3 en base + la ligne du fichier
    await expectNoSeriousViolations();
  });

  it('arret d’urgence : motif obligatoire, puis l’etat change et « Reprendre » apparait', async () => {
    const user = userEvent.setup();
    openAdmin('/admin/agregateurs');
    await user.click(await screen.findByRole('button', { name: /Arrêt d’urgence : NOKASH/ }));
    const dlg = await screen.findByRole('dialog', { name: /Arrêter NOKASH/ });
    await user.click(within(dlg).getByRole('button', { name: 'Arrêter les paiements' }));
    expect(within(dlg).getByText(/au moins 3 caractères/)).toBeInTheDocument();
    await user.type(within(dlg).getByLabelText('Motif'), 'Panne chez l’agrégateur');
    await user.click(within(dlg).getByRole('button', { name: 'Arrêter les paiements' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByRole('button', { name: /Reprendre : NOKASH/ })).toBeInTheDocument();
    // reprise
    await user.click(screen.getByRole('button', { name: /Reprendre : NOKASH/ }));
    const d2 = await screen.findByRole('dialog', { name: /Reprendre NOKASH/ });
    await user.type(within(d2).getByLabelText('Motif'), 'Retour à la normale');
    await user.click(within(d2).getByRole('button', { name: 'Reprendre les paiements' }));
    expect(await screen.findByRole('button', { name: /Arrêt d’urgence : NOKASH/ })).toBeInTheDocument();
  });

  it('ops lit mais ne peut pas arreter ; un compte sans role est refuse', async () => {
    login('u-ops');
    const { unmount } = openAdmin('/admin/agregateurs');
    await screen.findByRole('table');
    expect(screen.queryByRole('button', { name: /Arrêt d’urgence/ })).not.toBeInTheDocument();
    unmount();
    login('u-marthe');
    openAdmin('/admin/agregateurs');
    expect(await screen.findByText('Accès réservé')).toBeInTheDocument();
  });

  it('etat d’erreur avec reessai, etat vide, chargement', async () => {
    setTransport(failingTransport);
    const { unmount } = openAdmin('/admin/agregateurs');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    unmount();
    const empty: Transport = (m, u, i) => (u.endsWith('/admin/payment-aggregators') ? Promise.resolve(json(200, { data: [] })) : mockTransport(m, u, i));
    setTransport(empty);
    openAdmin('/admin/agregateurs');
    expect(await screen.findByText('Aucun agrégateur')).toBeInTheDocument();
  });
});

describe('fiche d’un agregateur', () => {
  it('montre parametres, etat des secrets (jamais la valeur), URL de rappel, IP et hotes', async () => {
    await openDetail('nokash');
    expect(screen.getByText('Merchant')).toBeInTheDocument(); // libelle humain ; le nom technique n'est repete que s'il differe
    expect(screen.getByText('recallfarm')).toBeInTheDocument();
    const secrets = screen.getByRole('heading', { name: 'Secrets' }).closest('section')!;
    expect(within(secrets).getByText('I space key')).toBeInTheDocument(); // libelle humain ; nom technique seulement s'il differe
    expect(within(secrets).getByText(/se termine par a1b2/)).toBeInTheDocument();
    expect(within(secrets).getByText(/génération 3 en attente/)).toBeInTheDocument();
    expect(within(secrets).getByText('X nk integration')).toBeInTheDocument();
    expect(within(secrets).getByText(/Variable du serveur/)).toBeInTheDocument();
    expect(screen.getByTestId('agg-url-payment')).toHaveTextContent('https://api.recallfarm.example/v1/connectors/nokash/payment');
    expect(screen.getByText('196.200.10.20')).toBeInTheDocument();
    expect(screen.getByText('pay.nokash.example')).toBeInTheDocument();
    expect(screen.getByText(/Non autorisé/)).toBeInTheDocument();
    expect(screen.getByText(/Dernier solde lu : /)).toBeInTheDocument();
    await expectNoSeriousViolations();
  });

  it('copie l’adresse de rappel, et dit quand la copie est impossible', async () => {
    const user = userEvent.setup();
    await openDetail('nokash');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await user.click(screen.getByRole('button', { name: 'Copier l’adresse payment' }));
    expect(writeText).toHaveBeenCalledWith('https://api.recallfarm.example/v1/connectors/nokash/payment');
    expect(await screen.findByText('Adresse copiée.')).toBeInTheDocument();
    writeText.mockRejectedValueOnce(new Error('refus'));
    await user.click(screen.getByRole('button', { name: 'Copier l’adresse refund' }));
    expect(await screen.findByText(/Copie impossible/)).toBeInTheDocument();
  });

  it('agregateur inconnu : message clair', async () => {
    login('u-super');
    openAdmin('/admin/agregateurs/inconnu');
    expect(await screen.findByText('Agrégateur introuvable')).toBeInTheDocument();
  });

  it('suspendu et inutilisable : bandeaux', async () => {
    login('u-super');
    openAdmin('/admin/agregateurs/orange_direct');
    expect(await screen.findByText('Paiements arrêtés')).toBeInTheDocument();
    expect(screen.getAllByText(/Pannes répétées/).length).toBeGreaterThan(0);
    expect(screen.getByText('Agrégateur inutilisable')).toBeInTheDocument();
  });

  it('ops : lecture seule, pas de bouton d’ecriture ni de test payant', async () => {
    await openDetail('nokash', 'u-ops');
    expect(screen.queryByRole('button', { name: /Remplacer le secret/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Arrêt d’urgence' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Nouveau brouillon' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Test payant' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tester la connexion' })).toBeEnabled();
    expect(screen.getByText(/réservé aux administrateurs/)).toBeInTheDocument();
  });

  it('arret d’urgence depuis la fiche', async () => {
    const user = userEvent.setup();
    await openDetail('nokash');
    await user.click(screen.getByRole('button', { name: 'Arrêt d’urgence' }));
    const dlg = await screen.findByRole('dialog');
    await user.type(within(dlg).getByLabelText('Motif'), 'Test de coupure');
    await user.click(within(dlg).getByRole('button', { name: 'Arrêter les paiements' }));
    expect(await screen.findByText('Paiements arrêtés')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reprendre' })).toBeInTheDocument();
  });
});

describe('secrets en ecriture seule', () => {
  it('la valeur part au serveur puis disparait : ni a l’ecran, ni dans le champ, ni relue', async () => {
    const user = userEvent.setup();
    const seen: string[] = [];
    const spy: Transport = (m, u, i) => {
      if (m === 'PUT' && /\/secrets\//.test(u)) seen.push(String(i.body));
      return mockTransport(m, u, i);
    };
    login('u-super');
    setTransport(spy);
    openAdmin('/admin/agregateurs/essai');
    await screen.findByRole('heading', { name: 'Secrets' });
    await user.click(await screen.findByRole('button', { name: 'Définir le secret api_key' }));
    const dlg = await screen.findByRole('dialog', { name: /Secret api_key/ });
    const field = within(dlg).getByLabelText('Valeur du secret') as HTMLInputElement;
    expect(field.type).toBe('password');
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer le secret' }));
    expect(within(dlg).getByText(/Saisissez la valeur/)).toBeInTheDocument();
    await user.type(field, 'SUPER-SECRET-VALUE-1234');
    // PENDANT la saisie : champ non controle, la valeur n'est jamais recopiee dans l'attribut `value` du DOM
    expect(document.body.innerHTML).not.toContain('SUPER-SECRET-VALUE-1234');
    expect(field.getAttribute('value')).toBeNull();
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer le secret' }));
    expect(await screen.findByText('Secret api_key enregistré.')).toBeInTheDocument();
    expect(seen).toEqual([JSON.stringify({ version: 1, value: 'SUPER-SECRET-VALUE-1234' })]);
    expect(document.body.innerHTML).not.toContain('SUPER-SECRET-VALUE-1234');
    // l'indice (4 derniers caracteres) n'est publie par le serveur que pour 16 caracteres ou plus
    expect(await screen.findByText(/se termine par 1234/)).toBeInTheDocument();
    // le champ est vide a la reouverture
    await user.click(screen.getByRole('button', { name: 'Remplacer le secret api_key' }));
    expect((await screen.findByLabelText('Valeur du secret')) as HTMLInputElement).toHaveValue('');
  });

  it('refus du serveur : erreur affichee, champ deja vide', async () => {
    const user = userEvent.setup();
    const refuse: Transport = (m, u, i) => (m === 'PUT' && /\/secrets\//.test(u) ? Promise.resolve(json(422, { error: { code: 'VALIDATION_ERROR', message: 'Forme invalide', details: { rule: 'PAY-AGG-SECRET-FORMAT' } } })) : mockTransport(m, u, i));
    login('u-super');
    setTransport(refuse);
    openAdmin('/admin/agregateurs/essai');
    await user.click(await screen.findByRole('button', { name: 'Définir le secret api_key' }));
    const dlg = await screen.findByRole('dialog');
    await user.type(within(dlg).getByLabelText('Valeur du secret'), 'abc');
    await user.click(within(dlg).getByRole('button', { name: 'Enregistrer le secret' }));
    expect(await within(dlg).findByRole('alert')).toHaveTextContent(/bon format/);
    expect(within(dlg).getByLabelText('Valeur du secret')).toHaveValue('');
  });

  it('sans brouillon ouvert, on ne peut pas ecrire de secret', async () => {
    await openDetail('orange_direct');
    expect(screen.getByRole('button', { name: 'Remplacer le secret api_key' })).toBeDisabled();
    expect(screen.getByText(/Créez d’abord un brouillon/)).toBeInTheDocument();
  });
});

describe('versions, quatre yeux, activation', () => {
  it('liste les versions avec leur statut', async () => {
    await openDetail('nokash');
    const table = screen.getByRole('table', { name: /Versions de l’agrégateur/ });
    expect(within(within(table).getByRole('row', { name: /v3/ })).getByText('Soumise')).toBeInTheDocument();
    expect(within(within(table).getByRole('row', { name: /v2/ })).getByText('Active')).toBeInTheDocument();
    expect(within(within(table).getByRole('row', { name: /v1/ })).getByText('Retirée')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Nouveau brouillon' })).not.toBeInTheDocument();
  });

  it('l’auteur ne peut pas approuver sa propre version : bouton desactive et explique', async () => {
    const user = userEvent.setup();
    await openDetail('nokash', 'u-super');
    await user.click(screen.getByRole('button', { name: 'Voir la version 3' }));
    const dlg = await screen.findByRole('dialog', { name: 'Version 3' });
    const btn = await within(dlg).findByRole('button', { name: 'Approuver' });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAccessibleDescription(/Quatre yeux/);
    expect(within(dlg).getByText(/Écarts avec la version active/)).toBeInTheDocument();
    expect(within(dlg).getByText('timeout_ms')).toBeInTheDocument();
    await expectNoSeriousViolations(dlg);
  });

  it('un autre administrateur approuve, puis active avec un motif', async () => {
    const user = userEvent.setup();
    await openDetail('nokash', 'u-admin2');
    await user.click(screen.getByRole('button', { name: 'Voir la version 3' }));
    const dlg = await screen.findByRole('dialog', { name: 'Version 3' });
    const approve = await within(dlg).findByRole('button', { name: 'Approuver' });
    expect(approve).toBeEnabled();
    await user.click(approve);
    expect(await screen.findByText('Version approuvée.')).toBeInTheDocument();
    await user.click(await within(dlg).findByRole('button', { name: 'Activer' }));
    const reason = await screen.findByRole('dialog', { name: /Activer la version 3/ });
    await user.type(within(reason).getByLabelText('Motif'), 'Mise en service');
    await user.click(within(reason).getByRole('button', { name: 'Activer' }));
    expect(await screen.findByText('Version activée.')).toBeInTheDocument();
    await waitFor(() => expect(within(screen.getByRole('table', { name: /Versions de l’agrégateur/ })).getByRole('row', { name: /v3/ })).toHaveTextContent('Active'));
  });

  it('renvoyer en brouillon demande un commentaire', async () => {
    const user = userEvent.setup();
    await openDetail('nokash', 'u-admin2');
    await user.click(screen.getByRole('button', { name: 'Voir la version 3' }));
    const dlg = await screen.findByRole('dialog', { name: 'Version 3' });
    await user.click(await within(dlg).findByRole('button', { name: 'Renvoyer' }));
    const d2 = await screen.findByRole('dialog', { name: /Renvoyer la version 3/ });
    await user.click(within(d2).getByRole('button', { name: 'Renvoyer' }));
    expect(within(d2).getByText(/au moins 3 caractères/)).toBeInTheDocument();
    await user.type(within(d2).getByLabelText('Commentaire'), 'Délai trop long');
    await user.click(within(d2).getByRole('button', { name: 'Renvoyer' }));
    expect(await screen.findByText('Version renvoyée en brouillon.')).toBeInTheDocument();
  });

  it('le serveur refuse le meme administrateur : message de la regle', async () => {
    const user = userEvent.setup();
    // transport qui laisse passer l'interface mais refuse l'approbation (garde cote serveur)
    const refuse: Transport = (m, u, i) => (m === 'POST' && u.endsWith('/approve') ? Promise.resolve(json(422, { error: { code: 'BUSINESS_RULE', message: 'x', details: { rule: 'PAY-AGG-4YEUX' } } })) : mockTransport(m, u, i));
    login('u-admin2');
    setTransport(refuse);
    openAdmin('/admin/agregateurs/nokash');
    await user.click(await screen.findByRole('button', { name: 'Voir la version 3' }));
    await user.click(await screen.findByRole('button', { name: 'Approuver' }));
    expect(await screen.findByText(/autre personne doit approuver/)).toBeInTheDocument();
  });

  it('brouillon : editeur JSON, erreurs de JSON, erreurs du validateur, enregistrement, soumission', async () => {
    const user = userEvent.setup();
    await openDetail('essai');
    await user.click(screen.getByRole('button', { name: 'Voir la version 1' }));
    const dlg = await screen.findByRole('dialog', { name: 'Version 1' });
    const area = (await within(dlg).findByLabelText('Descripteur (JSON)')) as HTMLTextAreaElement;
    expect(area).not.toHaveAttribute('readonly');
    await user.clear(area);
    await user.click(within(dlg).getByText('Enregistrer le brouillon'));
    expect(within(dlg).getByText(/pas du JSON valide/)).toBeInTheDocument();
    await user.click(area);
    await user.paste('[1]');
    await user.click(within(dlg).getByText('Enregistrer le brouillon'));
    expect(within(dlg).getByText(/doit être un objet/)).toBeInTheDocument();
    await user.clear(area);
    await user.click(area);
    await user.paste('{"base_url":"http://x.example","inbound_auth":{},"payment":{}}');
    await user.click(within(dlg).getByText('Enregistrer le brouillon'));
    expect(await within(dlg).findByText(/Le descripteur est invalide/)).toBeInTheDocument();
    expect(within(dlg).getByText(/https obligatoire/)).toBeInTheDocument();
    await user.clear(area);
    await user.click(area);
    await user.paste('{"base_url":"https://ok.example","inbound_auth":{},"payment":{}}');
    await user.selectOptions(within(dlg).getByLabelText('Mode'), 'production');
    await user.click(within(dlg).getByText('Enregistrer le brouillon'));
    expect(await screen.findByText('Brouillon enregistré.')).toBeInTheDocument();
    // la soumission est refusee : secrets requis manquants
    await user.click(within(dlg).getByRole('button', { name: 'Soumettre' }));
    expect(await within(dlg).findByText(/secrets requis ne sont pas définis/)).toBeInTheDocument();
  });

  it('nouveau brouillon : un seul a la fois', async () => {
    const user = userEvent.setup();
    await openDetail('orange_direct');
    await user.click(screen.getByRole('button', { name: 'Nouveau brouillon' }));
    expect(await screen.findByText('Brouillon v2 créé.')).toBeInTheDocument();
    expect(await screen.findByRole('dialog', { name: 'Version 2' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('table', { name: /Versions/ })).toHaveTextContent('v2'));
  });
});

describe('tests', () => {
  it('le test payant est desactive tant que la version n’est pas approuvee, avec la raison', async () => {
    const user = userEvent.setup();
    await openDetail('nokash');
    const paid = screen.getByRole('button', { name: 'Test payant' });
    // version par defaut : la v3 soumise
    expect(paid).toHaveAttribute('aria-disabled', 'true');
    expect(paid).toHaveAccessibleDescription(/approuvée ou active/);
    await user.click(paid);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Version à tester'), '2');
    expect(paid).toHaveAttribute('aria-disabled', 'false');
  });

  it('un test de connexion annonce son resultat (aria-live) et alimente l’historique', async () => {
    const user = userEvent.setup();
    await openDetail('nokash');
    const live = screen.getByTestId('agg-test-result');
    expect(live).toHaveAttribute('aria-live', 'polite');
    expect(live).toHaveAttribute('role', 'status');
    await user.click(screen.getByRole('button', { name: 'Lire le solde' }));
    await waitFor(() => expect(live).toHaveTextContent('Test réussi : Solde (version 3).'));
    expect(screen.getByRole('table', { name: 'Tests passés' })).toHaveTextContent('Solde lu (210 ms)');
  });

  it('un test echoue est annonce comme echoue', async () => {
    const user = userEvent.setup();
    const ko: Transport = (m, u, i) =>
      m === 'POST' && u.endsWith('/tests')
        ? Promise.resolve(json(200, { id: '00000000-0000-4000-8000-0000000000aa', kind: 'connexion', version: 3, sha256: 'a', passed: false, ran_at: new Date().toISOString(), ran_by: 'u-super', steps: [{ name: 'probe', ok: false, error: 'garde_sortie' }] }))
        : mockTransport(m, u, i);
    login('u-super');
    setTransport(ko);
    openAdmin('/admin/agregateurs/nokash');
    await user.click(await screen.findByRole('button', { name: 'Tester la connexion' }));
    await waitFor(() => expect(screen.getByTestId('agg-test-result')).toHaveTextContent('Test échoué : Connexion (version 3).'));
  });

  it('test payant : formulaire valide puis lancement sur une version approuvee ou active', async () => {
    const user = userEvent.setup();
    await openDetail('nokash');
    await user.selectOptions(screen.getByLabelText('Version à tester'), '2');
    await user.click(screen.getByRole('button', { name: 'Test payant' }));
    const dlg = await screen.findByRole('dialog', { name: /Test payant de la version 2/ });
    await user.click(within(dlg).getByRole('button', { name: 'Lancer le test' }));
    expect(within(dlg).getByText(/Numéro invalide/)).toBeInTheDocument();
    expect(within(dlg).getByText(/montant entier/)).toBeInTheDocument();
    await user.type(within(dlg).getByLabelText('Numéro à débiter'), '+237600000000');
    await user.type(within(dlg).getByLabelText('Montant (unité mineure)'), '200');
    // devise proposee d'apres params.currency, pays d'apres l'unique pays des routes
    expect(within(dlg).getByLabelText('Devise')).toHaveValue('XAF');
    expect(within(dlg).getByLabelText('Pays')).toHaveValue('CM');
    await user.clear(within(dlg).getByLabelText('Devise'));
    await user.click(within(dlg).getByRole('button', { name: 'Lancer le test' }));
    expect(within(dlg).getByText(/Trois lettres majuscules/)).toBeInTheDocument();
    await user.type(within(dlg).getByLabelText('Devise'), 'xaf');
    await user.click(within(dlg).getByRole('button', { name: 'Lancer le test' }));
    await waitFor(() => expect(screen.getByTestId('agg-test-result')).toHaveTextContent('Test réussi : Paiement plafonné (version 2).'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('refus du serveur sur le test payant : message de la regle', async () => {
    const user = userEvent.setup();
    const refuse: Transport = (m, u, i) => (m === 'POST' && u.endsWith('/tests') ? Promise.resolve(json(422, { error: { code: 'BUSINESS_RULE', message: 'x', details: { rule: 'PAY-AGG-TEST-UNAPPROVED' } } })) : mockTransport(m, u, i));
    login('u-super');
    setTransport(refuse);
    openAdmin('/admin/agregateurs/nokash');
    await screen.findByRole('heading', { name: 'Secrets' });
    await user.selectOptions(await screen.findByLabelText('Version à tester'), '2');
    await user.click(screen.getByRole('button', { name: 'Test payant' }));
    const dlg = await screen.findByRole('dialog');
    await user.type(within(dlg).getByLabelText('Numéro à débiter'), '+237600000000');
    await user.type(within(dlg).getByLabelText('Montant (unité mineure)'), '200');
    await user.click(within(dlg).getByRole('button', { name: 'Lancer le test' }));
    expect(await within(dlg).findByRole('alert')).toHaveTextContent(/version approuvée/);
  });
});

describe('journal', () => {
  it('liste les actions sans valeur secrete', async () => {
    await openDetail('nokash');
    const journal = screen.getByRole('heading', { name: 'Journal' }).closest('section')!;
    expect(await within(journal).findByText('Activation')).toBeInTheDocument();
    expect(within(journal).getByText(/Passage en production/)).toBeInTheDocument();
    expect(within(journal).getByText('Secret défini')).toBeInTheDocument();
  });

  it('pagine par curseur', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 25 }, (_, i) => ({ at: new Date(2026, 0, 1, 0, i).toISOString(), action: 'test', actor_id: null }));
    const paged: Transport = (m, u, i) => {
      if (m === 'GET' && /\/journal/.test(u)) {
        const c = Number(new URL(u, 'http://x').searchParams.get('cursor') ?? 0);
        return Promise.resolve(json(200, { data: many.slice(c, c + 20), next_cursor: c + 20 < many.length ? String(c + 20) : null }));
      }
      return mockTransport(m, u, i);
    };
    login('u-super');
    setTransport(paged);
    openAdmin('/admin/agregateurs/nokash');
    const more = await screen.findByRole('button', { name: 'Voir plus' });
    const journal = screen.getByRole('heading', { name: 'Journal' }).closest('section')!;
    expect(within(journal).getAllByText('Test')).toHaveLength(20);
    await user.click(more);
    await waitFor(() => expect(within(journal).getAllByText('Test')).toHaveLength(25));
    expect(screen.queryByRole('button', { name: 'Voir plus' })).not.toBeInTheDocument();
    expect(screen.getAllByText(/le système/).length).toBeGreaterThan(0);
  });
});

describe('import depuis l’environnement (RB-13)', () => {
  it('confirmation, puis seuls les noms importes sont affiches', async () => {
    const user = userEvent.setup();
    await openDetail('essai');
    await user.click(screen.getByRole('button', { name: 'Importer depuis l’environnement' }));
    const dlg = await screen.findByRole('dialog', { name: 'Importer depuis l’environnement' });
    expect(within(dlg).getByText('env_key')).toBeInTheDocument();
    await user.click(within(dlg).getByRole('button', { name: 'Importer' }));
    expect(await within(dlg).findByText('Secrets importés : env_key.')).toBeInTheDocument();
    await user.click(within(dlg).getAllByRole('button', { name: 'Fermer' }).at(-1)!);
    expect(await screen.findByText(/Coffre chiffré/)).toBeInTheDocument();
  });
  it('bloque sans brouillon', async () => {
    await openDetail('nokash');
    expect(screen.getByRole('button', { name: 'Importer depuis l’environnement' })).toBeDisabled();
  });
  it('absent pour ops', async () => {
    await openDetail('essai', 'u-ops');
    expect(screen.queryByRole('button', { name: 'Importer depuis l’environnement' })).not.toBeInTheDocument();
  });
  it('refus : message de la regle', async () => {
    const user = userEvent.setup();
    const refuse: Transport = (m, u, i) => (m === 'POST' && u.endsWith('/secrets/import-env') ? Promise.resolve(json(422, { error: { code: 'BUSINESS_RULE', message: 'x', details: { rule: 'PAY-AGG-ENV-MISSING' } } })) : mockTransport(m, u, i));
    login('u-super');
    setTransport(refuse);
    openAdmin('/admin/agregateurs/essai');
    await user.click(await screen.findByRole('button', { name: 'Importer depuis l’environnement' }));
    const dlg = await screen.findByRole('dialog');
    await user.click(within(dlg).getByRole('button', { name: 'Importer' }));
    expect(await within(dlg).findByRole('alert')).toHaveTextContent(/absente du serveur/);
  });
});

describe('details de revue', () => {
  it('pays et devise proposes sans valeur en dur', () => {
    expect(singleCountry(['CM:orange_money', 'CM:mtn_momo', '*:carte'])).toBe('CM');
    expect(singleCountry(['CM:a', 'SN:b'])).toBe('');
    expect(singleCountry([])).toBe('');
    expect(suggestedCurrency({ currency: 'xaf' })).toBe('XAF');
    expect(suggestedCurrency({ currency: 'xx' })).toBe('');
    expect(suggestedCurrency({})).toBe('');
  });
  it('action de journal inconnue : libelle lisible', () => {
    expect(actionLabel('creation')).toBe('Création');
    expect(actionLabel('nouvelle_action-future')).toBe('Nouvelle action future');
    expect(actionLabel('')).toBe('—');
  });
  it('l’anglais couvre toutes les cles du francais', () => {
    expect(Object.keys(AGG_EN).sort()).toEqual(Object.keys(AGG_FR).sort());
  });
  it('le montant du test payant est borne aux entiers surs', async () => {
    const user = userEvent.setup();
    await openDetail('nokash');
    await user.selectOptions(screen.getByLabelText('Version à tester'), '2');
    await user.click(screen.getByRole('button', { name: 'Test payant' }));
    const dlg = await screen.findByRole('dialog');
    await user.type(within(dlg).getByLabelText('Numéro à débiter'), '+237600000000');
    await user.type(within(dlg).getByLabelText('Montant (unité mineure)'), '99999999999999999999');
    await user.click(within(dlg).getByRole('button', { name: 'Lancer le test' }));
    expect(within(dlg).getByText(/montant entier/)).toBeInTheDocument();
  });
  it('clé i18n en double : erreur en développement', async () => {
    const { extendDict } = await import('../lib/i18n');
    expect(() => extendDict('fr', { 'agg.title': 'x' })).toThrow(/deja definies/);
  });
});
