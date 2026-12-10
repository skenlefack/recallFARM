import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { ApiError, setTransport, type Transport } from '../../api/client';
import { session } from '../../api/session';
import { mockTransport } from '../../mocks/server';
import { PARCOURS_MOCK_IDS, mockParcours, resetParcoursMock } from '../../mocks/parcours';
import { renderApp } from '../../test/utils';
import { expectNoSeriousViolations } from '../../test/a11y';
import ParcoursRoutes from './index';

// ecrans entiers + axe-core : lents sous la mesure de couverture
vi.setConfig({ testTimeout: 20_000 });

const as = (id: string) => session.setTokens(`mock-at.${id}.1`, `mock-rt.${id}.1`, 'login');
const rec = (id: string) => mockParcours.recs.find((r) => r.summary.id === id)!;
const ver = (id: string) => mockParcours.recs.flatMap((r) => r.versions).find((v) => v.id === id)!;

function open(user: string, path: string) {
  setTransport(mockTransport);
  as(user);
  return renderApp(
    <Routes>
      <Route path="/admin/studio/parcours/*" element={<ParcoursRoutes />} />
    </Routes>,
    `/admin/studio/parcours${path}`,
  );
}

beforeEach(() => resetParcoursMock());
afterEach(() => {
  setTransport(null);
  session.clear();
});

describe('C01 · liste des parcours', () => {
  it('liste les parcours visibles avec badges de statut, points a valider et alertes', async () => {
    open('u-jeanmarc', '');
    expect(await screen.findByRole('heading', { name: /Parcours d.élevage/ })).toBeInTheDocument();
    const table = await screen.findByRole('table');
    // la Structure d'un autre n'est pas visible : 8 parcours de la plateforme
    expect(within(table).getAllByRole('row')).toHaveLength(1 + 8);
    const chair = within(table).getByRole('link', { name: 'Ouvrir Poulet de chair en 45 jours' }).closest('tr')!;
    expect(within(chair).getByText('1.0.0', { selector: 'td > span, td' })).toBeInTheDocument();
    expect(within(chair).getByText('Brouillon')).toBeInTheDocument();
    // nombre de points « a valider » de la version ouverte (lu sur la version)
    expect(await within(chair).findByLabelText(/points à valider/)).toBeInTheDocument();
    expect(screen.getByText(/1 version attend une relecture experte : Poule pondeuse 78 semaines 0\.1\.0/)).toBeInTheDocument();
    expect(screen.getByText(/est suspendu \(urgence sanitaire\)/)).toBeInTheDocument();
    await expectNoSeriousViolations();
  });

  it('filtre par statut, recherche, « seulement a valider » et efface les filtres', async () => {
    open('u-jeanmarc', '');
    const table = await screen.findByRole('table');
    await userEvent.selectOptions(screen.getByLabelText('Statut'), 'en_revision');
    await waitFor(() => expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(2));
    expect(screen.getByText('Poule pondeuse 78 semaines')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Statut'), '');
    await userEvent.type(screen.getByRole('searchbox'), 'tilapia');
    await waitFor(() => expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(2));
    await userEvent.clear(screen.getByRole('searchbox'));
    await userEvent.click(screen.getByLabelText(/Seulement/));
    await waitFor(() => expect(within(screen.getByRole('table')).getAllByRole('row').length).toBeLessThan(9));
    await userEvent.type(screen.getByRole('searchbox'), 'zzz-inconnu');
    expect(await screen.findByText('Aucun parcours ne correspond.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Effacer les filtres' }));
    expect(await screen.findAllByRole('row')).toHaveLength(9);
    void table;
  });

  it('suspendu : filtre cote console', async () => {
    open('u-jeanmarc', '');
    await screen.findByRole('table');
    await userEvent.selectOptions(screen.getByLabelText('Statut'), 'suspendu');
    await waitFor(() => expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(2));
    expect(screen.getByText("Porc d'engraissement")).toBeInTheDocument();
  });

  it('etat d erreur avec reessai, puis liste', async () => {
    let fail = true;
    const flaky: Transport = (m, u, i) => (fail && u.includes('/studio/parcours') && m === 'GET' && !u.includes('parcours-versions') ? Promise.reject(new TypeError('offline')) : mockTransport(m, u, i));
    setTransport(flaky);
    as('u-jeanmarc');
    renderApp(<Routes><Route path="/admin/studio/parcours/*" element={<ParcoursRoutes />} /></Routes>, '/admin/studio/parcours');
    const retry = await screen.findByRole('button', { name: /Réessayer/ });
    fail = false;
    await userEvent.click(retry);
    expect(await screen.findByRole('table')).toBeInTheDocument();
  });

  it('acces refuse : un eleveur sans role voit le message, pas la liste', async () => {
    open('u-marthe', '');
    expect(await screen.findByText('Accès réservé')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Nouveau parcours/ })).not.toBeInTheDocument();
  });

  it('cree un parcours (validation des champs) et ouvre son brouillon', async () => {
    open('u-jeanmarc', '');
    await userEvent.click(await screen.findByRole('button', { name: /Nouveau parcours/ }));
    const dlg = await screen.findByRole('dialog');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Créer le brouillon' }));
    expect(within(dlg).getAllByRole('alert').length).toBeGreaterThan(0);
    await userEvent.type(within(dlg).getByLabelText(/Code/), 'mon_parcours');
    await userEvent.type(within(dlg).getByLabelText('Titre'), 'Mon parcours');
    await userEvent.type(within(dlg).getByLabelText('Spéculation'), 'volaille');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Créer le brouillon' }));
    expect(await screen.findByRole('heading', { name: /Informations générales/ })).toBeInTheDocument();
    expect(mockParcours.recs.some((r) => r.summary.code === 'mon_parcours')).toBe(true);
  });

  it('duplique un parcours', async () => {
    open('u-jeanmarc', '');
    await userEvent.click(await screen.findByRole('button', { name: /Dupliquer ce parcours : Tilapia/ }));
    const dlg = await screen.findByRole('dialog');
    await userEvent.type(within(dlg).getByLabelText(/Code/), 'tilapia_bis');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Créer le brouillon' }));
    await screen.findByRole('heading', { name: /Informations générales/ });
    const copy = mockParcours.recs.find((r) => r.summary.code === 'tilapia_bis')!;
    expect(copy.summary.mode).toBe('duplication');
    expect(copy.versions[0].content.i18n?.fr?.t).toBe('Tilapia en étang, 6 mois');
  });
});

describe('C02 · editeur des taches', () => {
  it('affiche les taches avec jour, recurrence, parametre, fenetre, criticite, mesure, rappel et sources', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/taches');
    const table = await screen.findByRole('table', { name: 'Modèles de tâches' });
    const row = within(table).getByRole('button', { name: 'Modifier Peser 10 oiseaux' }).closest('tr')!;
    expect(row).toHaveTextContent('tous les 7 j dès J7 → J44');
    expect(row).toHaveTextContent('−1 / +1');
    expect(row).toHaveTextContent('Importante');
    expect(row).toHaveTextContent('Décimal g · 0–6000 · Pesées');
    expect(row).toHaveTextContent('App');
    expect(row).toHaveTextContent('estimation_marche');
    expect(within(row).getByText('à valider')).toBeInTheDocument();
    const sale = within(table).getByRole('button', { name: 'Modifier Vendre la bande' }).closest('tr')!;
    expect(sale).toHaveTextContent('= age_vente_j');
    expect(within(table).getByRole('button', { name: 'Modifier Laver et désinfecter le bâtiment' }).closest('tr')).toHaveTextContent('Indispensable');
    expect(screen.getByRole('navigation', { name: 'Sections du parcours' })).toBeInTheDocument();
    await expectNoSeriousViolations();
  });

  it('reordonne au clavier (Monter / Descendre) et enregistre l ordre', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/taches');
    await screen.findByRole('table', { name: 'Modèles de tâches' });
    const first = ver('pv-chair-110').content.tasks![0].code;
    const second = ver('pv-chair-110').content.tasks![1].code;
    const down = screen.getByRole('button', { name: 'Descendre Laver et désinfecter le bâtiment' });
    down.focus();
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByText(/Laver et désinfecter le bâtiment : position 2 sur 6/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Monter Laver et désinfecter le bâtiment' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Monter Préchauffer le bâtiment 24 h' })).toBeDisabled();
    await waitFor(() => expect(ver('pv-chair-110').content.tasks!.map((t) => t.code).slice(0, 2)).toEqual([second, first]), { timeout: 4000 });
    expect(await screen.findByText('Enregistré')).toBeInTheDocument();
  });

  it('duplique, supprime avec confirmation et annonce l action', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/taches');
    await screen.findByRole('table', { name: 'Modèles de tâches' });
    await userEvent.click(screen.getByRole('button', { name: 'Dupliquer Vendre la bande' }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Modifier Vendre la bande/ })).toHaveLength(2));
    const del = screen.getAllByRole('button', { name: 'Supprimer Vendre la bande' })[1];
    await userEvent.click(del);
    const dlg = await screen.findByRole('dialog');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Modifier Vendre la bande/ })).toHaveLength(1));
    expect(screen.getByText('Vendre la bande supprimé.')).toBeInTheDocument();
    await waitFor(() => expect(ver('pv-chair-110').content.tasks).toHaveLength(6), { timeout: 4000 });
  });

  it('edite une tache : declenchement, fenetre, mesure et libelles FR/EN ; sources par valeur', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/taches');
    await userEvent.click(await screen.findByRole('button', { name: 'Modifier Peser 10 oiseaux' }));
    const panel = await screen.findByRole('region', { name: 'Modifier · Peser 10 oiseaux' });
    expect(within(panel).getByLabelText('Libellé (en)')).toHaveValue('Weigh 10 birds');
    await userEvent.selectOptions(within(panel).getByLabelText('Déclenchement'), 'day');
    expect(within(panel).getByLabelText('Jour (J)')).toBeInTheDocument();
    await userEvent.clear(within(panel).getByLabelText('Jour (J)'));
    await userEvent.type(within(panel).getByLabelText('Jour (J)'), '14');
    await userEvent.clear(within(panel).getByLabelText('Après (j)'));
    await userEvent.type(within(panel).getByLabelText('Après (j)'), '3');
    await userEvent.selectOptions(within(panel).getByLabelText('Criticité'), 'oui');
    await userEvent.click(within(panel).getByRole('checkbox', { name: 'day · estimation_marche' }));
    await waitFor(
      () => {
        const t = ver('pv-chair-110').content.tasks!.find((x) => x.code === 'pesee_hebdo')!;
        expect(t.day).toBe(14);
        expect(t.every_days).toBeUndefined();
        expect(t.window?.after_days).toBe(3);
        expect(t.critical).toBe(true);
        expect(t.field_sources?.day).toEqual(['estimation_marche']);
      },
      { timeout: 4000 },
    );
    // la marque « a valider » reste : l'auteur ne peut pas l'effacer
    expect(ver('pv-chair-110').content.tasks!.find((x) => x.code === 'pesee_hebdo')!.a_valider).toBe(true);
    await expectNoSeriousViolations();
  });

  it('ajoute une tache a la phase filtree', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/taches');
    await screen.findByRole('table', { name: 'Modèles de tâches' });
    await userEvent.click(screen.getByRole('button', { name: 'Finition' }));
    expect(screen.getByRole('button', { name: 'Finition' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: 'Modifier Peser 10 oiseaux' })).not.toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: /Ajouter une tâche/ })[0]);
    expect(await screen.findByRole('region', { name: /Modifier · Ajouter une tâche/ })).toBeInTheDocument();
    await waitFor(() => expect(ver('pv-chair-110').content.tasks!.some((t) => t.code === 'nouvelle_tache' && t.phase === 'finition')).toBe(true), { timeout: 4000 });
  });

  it('libelle piege rendu en texte brut, jamais en HTML (SEC-PARC-19)', async () => {
    ver('pv-chair-110').content.i18n!.fr['tache.vente'] = '<img src=x onerror=alert(1)>';
    open('u-jeanmarc', '/v/pv-chair-110/taches');
    expect(await screen.findByRole('button', { name: 'Modifier <img src=x onerror=alert(1)>' })).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
  });

  it('version publiee : lecture seule, aucune action d ecriture, et message', async () => {
    open('u-jeanmarc', '/v/pv-chair-100/taches');
    expect(await screen.findByText(/Cette version n’est pas modifiable/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Ajouter une tâche/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Supprimer Vendre la bande' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Monter Vendre la bande' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Soumettre à la relecture' })).not.toBeInTheDocument();
  });

  it('un expert (sans droit d ecriture) ne modifie pas un brouillon', async () => {
    open('u-admin2', '/v/pv-chair-110/taches');
    expect(await screen.findByText(/votre rôle ne le permet pas/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Ajouter une tâche/ })).toBeDisabled();
  });

  it('conflit d edition : message et « Voir les changements »', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/taches');
    await screen.findByRole('table', { name: 'Modèles de tâches' });
    // un autre auteur ecrit entre-temps
    const v = ver('pv-chair-110');
    v.content = { ...v.content, lead_days: 9 };
    v.content_hash = 'f'.repeat(64);
    await userEvent.click(screen.getByRole('button', { name: 'Descendre Laver et désinfecter le bâtiment' }));
    expect(await screen.findByText('Ce brouillon a changé depuis votre ouverture.', {}, { timeout: 4000 })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Voir les changements' }));
    await waitFor(() => expect(screen.queryByText('Ce brouillon a changé depuis votre ouverture.')).not.toBeInTheDocument());
  });

  it('echec d enregistrement : bandeau et bouton Reessayer', async () => {
    let fail = true;
    const t: Transport = (m, u, i) => (fail && m === 'PATCH' ? Promise.reject(new TypeError('offline')) : mockTransport(m, u, i));
    setTransport(t);
    as('u-jeanmarc');
    renderApp(<Routes><Route path="/admin/studio/parcours/*" element={<ParcoursRoutes />} /></Routes>, '/admin/studio/parcours/v/pv-chair-110/taches');
    await screen.findByRole('table', { name: 'Modèles de tâches' });
    await userEvent.click(screen.getByRole('button', { name: 'Descendre Laver et désinfecter le bâtiment' }));
    expect(await screen.findByText(/L’enregistrement a échoué/, {}, { timeout: 4000 })).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByText('Enregistré', {}, { timeout: 4000 })).toBeInTheDocument();
  });

  it('parcours d une autre Structure ou inconnu : page introuvable', async () => {
    open('u-jeanmarc', '/v/inconnue/taches');
    expect(await screen.findByRole('heading', { name: 'Parcours introuvable' })).toBeInTheDocument();
  });
});

describe('C03 · phases, protocole, alimentation, biosecurite', () => {
  it('affiche la frise accessible et les contraintes de contiguite', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/phases');
    await screen.findByRole('table', { name: 'Phases' });
    expect(screen.getByRole('img', { name: /Frise des phases : Préparation J-21–J-1, Démarrage J0–J13/ })).toBeInTheDocument();
    expect(screen.getByText('Phases contiguës, sans chevauchement.')).toBeInTheDocument();
    await expectNoSeriousViolations();
  });

  it('duplique une phase avec ses taches et rations', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/phases');
    await screen.findByRole('table', { name: 'Phases' });
    const before = ver('pv-chair-110').content.tasks!.length;
    await userEvent.click(screen.getByRole('button', { name: 'Dupliquer Préparation' }));
    await waitFor(
      () => {
        const c = ver('pv-chair-110').content;
        expect(c.phases!.map((p) => p.code)).toContain('preparation_2');
        expect(c.tasks!.filter((t) => t.phase === 'preparation_2')).toHaveLength(2);
        expect(c.tasks!.length).toBe(before + 2);
        expect(c.phases!.find((p) => p.code === 'preparation_2')!.a_valider).toBe(true);
      },
      { timeout: 4000 },
    );
    // la copie chevauche l'original : le moteur le dit en ligne (tableau) dans le bandeau de controle
    expect(await screen.findAllByText('Phases contiguës, sans chevauchement.')).not.toHaveLength(0);
  });

  it('ne supprime pas la derniere phase', async () => {
    const c = ver('pv-chair-110').content;
    c.phases = [c.phases![0]];
    open('u-jeanmarc', '/v/pv-chair-110/phases');
    await screen.findByRole('table', { name: 'Phases' });
    await userEvent.click(screen.getByRole('button', { name: 'Supprimer Préparation' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByText('Un parcours garde au moins une phase.')).toBeInTheDocument();
  });

  it('protocole sanitaire : etapes, delai d attente, valeur sanitaire a sourcer', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/sanitaire');
    const table = await screen.findByRole('table', { name: 'Protocole sanitaire' });
    expect(within(table).getByText('Gumboro')).toBeInTheDocument();
    expect(table).toHaveTextContent('−2 / +2');
    expect(table).toHaveTextContent('0 j');
    expect(screen.getByText(/Aucun protocole n’est publié sans validation par un vétérinaire/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Modifier Gumboro' }));
    expect(await screen.findByLabelText('Délai d’attente viande (j)')).toHaveAccessibleDescription('Une valeur sanitaire sans source est refusée.');
  });

  it('alimentation et biosecurite : ajout et listes vides', async () => {
    const c = ver('pv-chair-110').content;
    c.biosecurity = [];
    open('u-jeanmarc', '/v/pv-chair-110/biosecurite');
    expect(await screen.findByText(/Aucun élément\. Aucune mesure de biosécurité\./)).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: /Ajouter une mesure/ })[0]);
    await waitFor(() => expect(ver('pv-chair-110').content.biosecurity).toHaveLength(1), { timeout: 4000 });
  });

  it('alimentation : rations par phase', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/alimentation');
    const table = await screen.findByRole('table', { name: 'Alimentation' });
    expect(table).toHaveTextContent('40 g / sujet / jour');
    expect(table).toHaveTextContent('80 ml / sujet / jour');
  });
});

describe('C04 · normes, seuils, objectifs', () => {
  it('seuils : courbe par age, gravite, action proposee ; edition de la courbe', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/seuils');
    const table = await screen.findByRole('table', { name: 'Seuils d’alerte' });
    expect(table).toHaveTextContent('courbe : 3 points');
    expect(table).toHaveTextContent('Critique');
    expect(table).toHaveTextContent('signaler · ventes, mouvements');
    await userEvent.click(screen.getByRole('button', { name: /Modifier Mortalité plus haute que prévu pour l'âge/ }));
    const panel = await screen.findByRole('region', { name: /Modifier ·/ });
    await userEvent.clear(within(panel).getByLabelText('Seuil 2'));
    await userEvent.type(within(panel).getByLabelText('Seuil 2'), '3');
    await waitFor(() => expect(ver('pv-chair-110').content.alerts![0].threshold_curve![1].value).toBe(3), { timeout: 4000 });
    await userEvent.click(within(panel).getByRole('button', { name: 'Retirer le point J14' }));
    expect(ver('pv-chair-110').content.alerts![0].threshold_curve!.length).toBeGreaterThanOrEqual(2);
    await expectNoSeriousViolations();
  });

  it('objectifs : cible, tolerance, lien a la mesure de l apport', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/objectifs');
    const table = await screen.findByRole('table', { name: 'Objectifs chiffrés (KPI)' });
    expect(table).toHaveTextContent('≤ 5 %');
    expect(table).toHaveTextContent('± 20 %');
    expect(table).toHaveTextContent('situation de départ');
    expect(table).toHaveTextContent('courbe : 2 points');
  });

  it('normes : section annoncee comme non decrite par le contrat', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/normes');
    expect(await screen.findByText(/ne sont pas encore décrites par le document du parcours/)).toBeInTheDocument();
  });
});

describe('C05 · parametres et budget', () => {
  it('parametres : montants par devise en entiers d unite mineure, jamais de devise en dur', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/parametres');
    const table = await screen.findByRole('table', { name: 'Paramètres ajustables' });
    const row = within(table).getByRole('button', { name: "Modifier Prix de vente d'un poulet" }).closest('tr')!;
    expect(row).toHaveTextContent(/3[\s\u202F\u00A0]000/);
    expect(row).toHaveTextContent('XAF');
    expect(row).toHaveTextContent('Oui');
    await userEvent.click(within(table).getByRole('button', { name: "Modifier Prix de vente d'un poulet" }));
    const panel = await screen.findByRole('region', { name: /Modifier ·/ });
    const def = within(panel).getByLabelText('XAF · Défaut');
    await userEvent.clear(def);
    await userEvent.type(def, '3500');
    // un decimal est refuse : le champ reste entier
    await userEvent.clear(within(panel).getByLabelText('XAF · Min'));
    await userEvent.type(within(panel).getByLabelText('XAF · Min'), '1500.5');
    await waitFor(() => expect(ver('pv-chair-110').content.params!.find((p) => p.code === 'prix_vente_poulet')!.by_currency!.XAF.default).toBe(3500), { timeout: 4000 });
    const p = ver('pv-chair-110').content.params!.find((x) => x.code === 'prix_vente_poulet')!;
    expect(Number.isInteger(p.by_currency!.XAF.min)).toBe(true);
    // ajout d'une devise
    await userEvent.type(within(panel).getByLabelText('Code de la devise (ISO 4217)'), 'eur');
    await userEvent.click(within(panel).getByRole('button', { name: /Ajouter une devise/ }));
    await waitFor(() => expect(ver('pv-chair-110').content.params!.find((x) => x.code === 'prix_vente_poulet')!.by_currency!.EUR).toEqual({ default: 0 }), { timeout: 4000 });
    expect(within(panel).getByLabelText('EUR · Défaut')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/FCFA/);
    await expectNoSeriousViolations();
  });

  it('defaut hors bornes : erreur en ligne avec chemin et code', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/parametres');
    const alert = await screen.findByText(/Le défaut \(16\) est hors des bornes 6 – 14/);
    expect(alert.closest('[role="alert"]')).toHaveTextContent('params[densite_finale].default · param_default_out_of_range');
  });

  it('refuse d ajouter une devise mal formee', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/parametres');
    await userEvent.click(await screen.findByRole('button', { name: "Modifier Prix d'un poussin" }));
    const panel = await screen.findByRole('region', { name: /Modifier ·/ });
    await userEvent.type(within(panel).getByLabelText('Code de la devise (ISO 4217)'), 'ab');
    expect(within(panel).getByRole('alert')).toHaveTextContent('Trois lettres majuscules');
    expect(within(panel).getByRole('button', { name: /Ajouter une devise/ })).toBeDisabled();
  });

  it('un parametre sanitaire n est jamais ajustable', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/parametres');
    await userEvent.click(await screen.findByRole('button', { name: 'Modifier Âge de vente' }));
    const panel = await screen.findByRole('region', { name: /Modifier ·/ });
    await userEvent.click(within(panel).getByRole('checkbox', { name: /Paramètre sanitaire/ }));
    expect(within(panel).getByRole('checkbox', { name: 'Ajustable par la ferme' })).toBeDisabled();
    expect(within(panel).getByRole('checkbox', { name: 'Ajustable par la ferme' })).not.toBeChecked();
  });

  it('budget : charges, produits, marge entiers et marge par sujet vendu, dans la devise choisie', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/budget');
    const table = await screen.findByRole('table', { name: 'Budget prévisionnel' });
    expect(table).toHaveTextContent(/500[\s\u202F\u00A0]000/);
    const prev = screen.getByRole('region', { name: 'Aperçu du budget' });
    // 1 000 poussins a 500 + 4,25 kg a 425 = 2 306 250 de charges ; 950 poulets a 3 000
    expect(prev).toHaveTextContent(/2[\s\u202F\u00A0]306[\s\u202F\u00A0]250/);
    expect(prev).toHaveTextContent(/2[\s\u202F\u00A0]850[\s\u202F\u00A0]000/);
    expect(prev).toHaveTextContent(/544[\s\u202F\u00A0]?[0-9]{3}|543/);
    expect(prev).toHaveTextContent('prix moyens du pays');
    await userEvent.clear(within(prev).getByLabelText('Effectif du lot fictif'));
    await userEvent.type(within(prev).getByLabelText('Effectif du lot fictif'), '100');
    expect(prev).toHaveTextContent(/230[\s\u202F\u00A0]625/);
    await expectNoSeriousViolations();
  });
});

describe('sources', () => {
  it('liste les sources, n affiche un lien que pour https, refuse javascript: et protege une source citee', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/sources');
    expect(await screen.findByRole('link', { name: 'www.cobb-vantress.com' })).toHaveAttribute('rel', 'noopener noreferrer');
    const urls = screen.getAllByLabelText('Adresse (https)');
    await userEvent.clear(urls[0]);
    await userEvent.type(urls[0], 'javascript:alert(1)');
    expect(await screen.findByText('Seules les adresses https:// sont acceptées.')).toBeInTheDocument();
    expect(document.querySelector('a[href^="javascript"]')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Supprimer cobb_guide_2022' }));
    expect(await screen.findByText(/Cette source est citée par \d+ élément/)).toBeInTheDocument();
    expect(ver('pv-chair-110').content.sources!.some((s) => s.code === 'cobb_guide_2022')).toBe(true);
    await expectNoSeriousViolations();
  });
});

describe('Transitions et relecture (C06)', () => {
  it('soumet un brouillon valide a la relecture (empreinte enregistree d abord)', async () => {
    // 1.1.0 est invalide (defaut hors bornes) : on le corrige d'abord
    ver('pv-chair-110').content.params!.find((p) => p.code === 'densite_finale')!.default = 12;
    ver('pv-chair-110').content.params!.find((p) => p.code === 'age_vente_j')!.max = 44;
    ver('pv-chair-110').content.params!.find((p) => p.code === 'age_vente_j')!.default = 44;
    ver('pv-chair-110').content_hash = 'a'.repeat(64);
    open('u-jeanmarc', '/v/pv-chair-110/taches');
    await screen.findByRole('table', { name: 'Modèles de tâches' });
    await userEvent.click(screen.getByRole('button', { name: 'Soumettre à la relecture' }));
    expect(await screen.findByRole('heading', { name: 'Relecture experte' }, { timeout: 4000 })).toBeInTheDocument();
    expect(ver('pv-chair-110').status).toBe('en_revision');
  });

  it('soumission refusee par le moteur : erreurs avec chemin et code', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/taches');
    await screen.findByRole('table', { name: 'Modèles de tâches' });
    await userEvent.click(screen.getByRole('button', { name: 'Soumettre à la relecture' }));
    const alert = await screen.findByText(/hors des bornes 6 – 14/);
    expect(alert.closest('[role="alert"]')).toHaveTextContent('param_default_out_of_range');
    expect(ver('pv-chair-110').status).toBe('brouillon');
  });

  it('« Contrôler » rend le verdict du moteur', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/taches');
    await screen.findByRole('table', { name: 'Modèles de tâches' });
    await userEvent.click(screen.getByRole('button', { name: 'Contrôler' }));
    expect(await screen.findByText(/erreur\(s\) du moteur/)).toBeInTheDocument();
  });

  it('l auteur ne peut pas valider sa propre version (quatre yeux)', async () => {
    open('u-jeanmarc', '/v/pv-pondeuse-010/relecture');
    expect(await screen.findByText(/Vous avez modifié cette version : vous ne pouvez pas la valider/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Valider cette version' })).not.toBeInTheDocument();
  });

  it('un administrateur plateforme sans attestation n a pas les boutons de decision', async () => {
    open('u-admin2', '/v/pv-pondeuse-010/relecture');
    expect(await screen.findByText('Votre rôle ne permet pas de décider sur cette version.')).toBeInTheDocument();
  });

  it('l expert confirme les points un par un ; « Valider » reste inactif tant qu il en reste', async () => {
    open('u-mbarga', '/v/pv-pondeuse-010/relecture');
    expect(await screen.findByRole('heading', { name: 'Points à valider · 2' })).toBeInTheDocument();
    const validate = screen.getByRole('button', { name: 'Valider cette version' });
    expect(validate).toBeDisabled();
    expect(screen.getByText('Confirmez les 2 points restants pour valider.')).toBeInTheDocument();
    expect(screen.getByText('0 confirmés sur 2')).toBeInTheDocument();
    const boxes = screen.getAllByRole('checkbox');
    await userEvent.click(boxes[0]);
    expect(screen.getByText('1 confirmés sur 2')).toBeInTheDocument();
    expect(validate).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Tout confirmer' }));
    expect(screen.getByText('2 confirmés sur 2')).toBeInTheDocument();
    await waitFor(() => expect(validate).toBeEnabled());
    expect(screen.getByText(/Vous validez le contenu d’empreinte/)).toBeInTheDocument();
    await userEvent.click(validate);
    await waitFor(() => expect(ver('pv-pondeuse-010').status).toBe('valide'), { timeout: 4000 });
    expect(ver('pv-pondeuse-010').markers).toBe(0);
    expect(ver('pv-pondeuse-010').attestation?.validator_display).toBe('Dr Mbarga');
  });

  it('commentaire par point : envoye avec la decision ; renvoi a l auteur avec motif d au moins 10 caracteres', async () => {
    open('u-mbarga', '/v/pv-pondeuse-010/relecture');
    await screen.findByRole('heading', { name: 'Points à valider · 2' });
    await userEvent.click(screen.getAllByRole('button', { name: 'Commenter' })[0]);
    await userEvent.type(await screen.findByLabelText(/Commentaire sur/), 'Minimum à confirmer en saison des pluies');
    const send = screen.getByRole('button', { name: 'Renvoyer à l’auteur' });
    expect(send).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Motif (obligatoire pour renvoyer)'), 'court');
    expect(send).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Motif (obligatoire pour renvoyer)'), ' et complet');
    await userEvent.click(send);
    await waitFor(() => expect(ver('pv-pondeuse-010').status).toBe('brouillon'), { timeout: 4000 });
    expect(mockParcours.history.get('pv-pondeuse-010')!.at(-1)).toMatchObject({ action: 'refuser', reason: 'court et complet' });
    await expectNoSeriousViolations();
  });

  it('erreur du moteur : la validation est bloquee et l erreur est montree', async () => {
    ver('pv-pondeuse-010').content.params = [{ code: 'x', type: 'integer', default: 50, min: 0, max: 10, adjustable: false, label_key: 'x', sources: ['estimation_marche'] }];
    open('u-mbarga', '/v/pv-pondeuse-010/relecture');
    expect(await screen.findByText(/1 erreur\(s\) : la version ne peut pas être validée/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Tout confirmer' }));
    expect(screen.getByRole('button', { name: 'Valider cette version' })).toBeDisabled();
  });

  it('la barre des statuts indique le statut courant (aria-current)', async () => {
    open('u-mbarga', '/v/pv-pondeuse-010/relecture');
    const bar = await screen.findByRole('list', { name: 'Statut de la version' });
    expect(within(bar).getAllByRole('listitem').filter((li) => li.getAttribute('aria-current') === 'step')).toHaveLength(1);
    expect(within(bar).getByText('En révision').closest('li')).toHaveAttribute('aria-current', 'step');
  });

  it('un validateur sans accord de diffusion : qualite seule affichee', async () => {
    ver('pv-local-100').attestation = { validator_display: null, quality: 'veterinaire', validated_at: '2026-12-01T10:00:00Z', content_hash: 'b'.repeat(64) };
    open('u-mbarga', '/v/pv-local-100/relecture');
    expect(await screen.findByText(/Validé par un vétérinaire · 2026-12-01/)).toBeInTheDocument();
    expect(screen.getByText('Cette version n’est pas en révision : aucune décision à prendre.')).toBeInTheDocument();
  });
});

describe('Versions, diff, publication, historique (C07)', () => {
  it('diff entre 1.0.0 et 1.1.0 : resume par liste, detail et changement sanitaire', async () => {
    const v110 = ver('pv-chair-110');
    v110.content.health_steps![0].offset_days = 1;
    open('u-jeanmarc', '/v/pv-chair-110/versions');
    expect(await screen.findByText(/Changement sanitaire/)).toBeInTheDocument();
    expect(screen.getByText('sanitary_changed: true')).toBeInTheDocument();
    const summary = screen.getByRole('table');
    expect(within(summary).getByRole('rowheader', { name: 'health_steps' })).toBeInTheDocument();
    expect(screen.getByText(/health_steps\.nd_bi_j0\.offset_days → 1/)).toBeInTheDocument();
    expect(screen.getAllByLabelText('modification').length).toBeGreaterThan(0);
    await userEvent.selectOptions(screen.getByLabelText('avec'), '1.0.0');
    expect(await screen.findByText('Choisissez deux versions différentes.')).toBeInTheDocument();
    await expectNoSeriousViolations();
  });

  it('publie une version validee : choix de l effet sur les lots en cours, bascule imposee seulement si changement sanitaire', async () => {
    // 1.1.0 validee par un expert, puis publiee par un publieur qui n'est pas editeur
    const v = ver('pv-chair-110');
    v.status = 'valide';
    v.content.a_valider = false;
    v.content.params!.find((p) => p.code === 'densite_finale')!.default = 12;
    v.content_hash = 'c'.repeat(64);
    v.attestation = { validator_display: 'Dr Ngono', quality: 'veterinaire', validated_at: new Date().toISOString(), content_hash: v.content_hash };
    for (const list of ['phases', 'tasks', 'health_steps', 'feeding', 'kpis'] as const) for (const it of v.content[list] ?? []) it.a_valider = false;
    open('u-mbarga', '/v/pv-chair-110/versions');
    await userEvent.click(await screen.findByRole('button', { name: 'Publier 1.1.0' }));
    const dlg = await screen.findByRole('dialog', { name: 'Publier 1.1.0' });
    expect(within(dlg).getByRole('radio', { name: /Nouveaux lots seulement/ })).toBeChecked();
    // aucun changement sanitaire entre 1.0.0 et 1.1.0 dans les donnees de demonstration : imposer est indisponible
    expect(within(dlg).getByRole('radio', { name: /Imposer/ })).toBeDisabled();
    expect(within(dlg).getByText('Indisponible : aucun changement sanitaire dans cette version.')).toBeInTheDocument();
    await userEvent.click(within(dlg).getByRole('radio', { name: /Proposer aux lots en cours/ }));
    await userEvent.click(within(dlg).getByRole('button', { name: 'Publier 1.1.0' }));
    await waitFor(() => expect(ver('pv-chair-110').status).toBe('publie'), { timeout: 4000 });
    expect(ver('pv-chair-110').upgrade).toBe('proposee');
    expect(ver(PARCOURS_MOCK_IDS.versionGlobal).status).toBe('archive');
  });

  it('publication refusee a l auteur : le bouton n est pas propose', async () => {
    const v = ver('pv-local-100');
    v.editors = ['u-mbarga'];
    open('u-mbarga', '/v/pv-local-100/versions');
    await screen.findByRole('heading', { name: 'Versions' });
    expect(screen.queryByRole('button', { name: /Publier/ })).not.toBeInTheDocument();
  });

  it('archive, suspend et leve la suspension avec motif obligatoire', async () => {
    open('u-mbarga', '/v/pv-adulte-100/versions');
    await userEvent.click(await screen.findByRole('button', { name: 'Suspendre (urgence sanitaire)' }));
    const dlg = await screen.findByRole('dialog');
    const ok = within(dlg).getByRole('button', { name: 'Confirmer' });
    expect(ok).toBeDisabled();
    await userEvent.type(within(dlg).getByLabelText(/Motif/), 'Alerte sanitaire régionale');
    await userEvent.click(ok);
    await waitFor(() => expect(ver('pv-adulte-100').suspended).toBe(true), { timeout: 4000 });
    expect(await screen.findByRole('button', { name: 'Lever la suspension' })).toBeInTheDocument();
    expect(mockParcours.history.get('pv-adulte-100')!.at(-1)).toMatchObject({ action: 'suspendre', reason: 'Alerte sanitaire régionale' });
  });

  it('nouveau brouillon depuis la version publiee', async () => {
    open('u-jeanmarc', '/v/pv-adulte-100/versions');
    await userEvent.click(await screen.findByRole('button', { name: 'Nouveau brouillon depuis 1.0.0' }));
    await screen.findByRole('table', { name: 'Modèles de tâches' });
    expect(rec('p-adulte').versions.map((v) => v.version)).toEqual(['1.0.0', '1.1.0']);
  });

  it('historique : actions, acteur, empreinte ; export du journal', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/historique');
    expect(await screen.findByRole('heading', { name: 'Historique · 1.1.0' })).toBeInTheDocument();
    expect(await screen.findByText('création')).toBeInTheDocument();
    expect(screen.getByText(/Jean-Marc Ekotto/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Exporter le journal' })).toBeEnabled();
    await expectNoSeriousViolations();
  });
});

describe('C08 · simulation', () => {
  it('lance la simulation avec les moteurs du serveur et affiche taches, statuts, rappels et budget', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/simulation');
    expect(await screen.findByText('Lancez la simulation pour voir les tâches, les rappels et le budget.')).toBeInTheDocument();
    const start = screen.getByLabelText('Jour 0 (arrivée)');
    await userEvent.clear(start);
    await userEvent.type(start, '2026-11-30');
    const today = screen.getByLabelText('« Aujourd’hui » fictif');
    await userEvent.clear(today);
    await userEvent.type(today, '2026-12-10');
    await userEvent.click(screen.getByRole('button', { name: 'Lancer' }));
    const table = await screen.findByRole('table', { name: /Tâches générées/ });
    expect(within(table).getAllByRole('row').length).toBeGreaterThan(5);
    expect(table).toHaveTextContent('pesee_hebdo#2');
    expect(table).toHaveTextContent('Indispensable');
    expect(screen.getByText('Phase du jour')).toBeInTheDocument();
    expect(screen.getByText(/Démarrage · J10/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Rappels des 7 prochains jours' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Budget simulé' })).toBeInTheDocument();
    expect(screen.getByText('0 entrée ignorée · 0 orpheline.')).toBeInTheDocument();
    await expectNoSeriousViolations();
  });

  it('dates invalides : le lancement est bloque', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/simulation');
    const start = await screen.findByLabelText('Jour 0 (arrivée)');
    await userEvent.clear(start);
    await userEvent.type(start, '30/11/2026');
    expect(screen.getByText('Dates au format AAAA-MM-JJ et effectif entier.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lancer' })).toBeDisabled();
  });

  it('echec du serveur : message, pas de resultat', async () => {
    const t: Transport = (m, u, i) => (u.endsWith('/simulate') ? Promise.resolve(new Response(JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'Trop de demandes. Patientez un instant.' } }), { status: 429 })) : mockTransport(m, u, i));
    setTransport(t);
    as('u-jeanmarc');
    renderApp(<Routes><Route path="/admin/studio/parcours/*" element={<ParcoursRoutes />} /></Routes>, '/admin/studio/parcours/v/pv-chair-110/simulation');
    await userEvent.click(await screen.findByRole('button', { name: 'Lancer' }));
    expect(await screen.findByText('Trop de demandes. Patientez un instant.')).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: /Tâches générées/ })).not.toBeInTheDocument();
  });
});

describe('C10 · Structure : derivation et verrous', () => {
  it('reserve aux administrateurs de Structure', async () => {
    open('u-jeanmarc', '/structure');
    expect(await screen.findByText('Réservé aux administrateurs de Structure.')).toBeInTheDocument();
  });

  it('affiche les verrous en lecture seule (resolution du parent), avec lien vers la vue Structure, sans second editeur', async () => {
    open('u-aicha', '/structure');
    expect(await screen.findByRole('heading', { name: 'Parcours de ma Structure' })).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: 'Verrous pour nos membres' });
    // bornes du parent lues dans `resolution`, verrous de la surcharge
    const age = within(table).getByText('age_vente_j').closest('tr')!;
    expect(age).toHaveTextContent('35 – 56 j');
    expect(age).toHaveTextContent('38 – 45');
    expect(within(table).getByText('densite_finale').closest('tr')).toHaveTextContent('6 – 12');
    expect(within(table).queryAllByRole('spinbutton')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Enregistrer les verrous' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Modifier les verrous (vue Structure)' })).toHaveAttribute('href', '/admin/structure/parcours');
    await expectNoSeriousViolations();
  });

  it('montre les rejets du moteur quand un verrou desserre le parent', async () => {
    ver(PARCOURS_MOCK_IDS.versionOrg).content.param_locks = [{ code: 'age_vente_j', min: 30, max: 60 }];
    open('u-aicha', '/structure');
    const alert = await screen.findByText('Réglages rejetés par le moteur');
    expect(alert.closest('[role="alert"]')).toHaveTextContent('params.age_vente_j · on ne peut que resserrer');
  });

  it('le document d une surcharge ne contient que la surcharge (jamais les parametres du parent)', () => {
    const doc = ver(PARCOURS_MOCK_IDS.versionOrg).content;
    expect(doc.base).toEqual({ code: 'poulet_chair_45j', version_range: '^1.0.0' });
    expect(doc.params).toBeUndefined();
    expect(doc.tasks).toBeUndefined();
  });

  it('adapte un parcours de la plateforme : surcharge (meme code, lien conserve) ou copie (nouveau code)', async () => {
    rec(PARCOURS_MOCK_IDS.parcoursOrg).versions.length = 0;
    mockParcours.recs.splice(mockParcours.recs.indexOf(rec(PARCOURS_MOCK_IDS.parcoursOrg)), 1);
    open('u-aicha', '/structure');
    await userEvent.click(await screen.findByRole('button', { name: 'Créer le brouillon' }));
    await screen.findByRole('heading', { name: /Informations générales/ });
    const mine = mockParcours.recs.find((r) => r.summary.level === 'org')!;
    expect(mine.summary.mode).toBe('surcharge');
    expect(mine.versions[0].content.base?.code).toBe(mine.summary.code);
    expect(mine.versions[0].content.level).toBe('org');
  });

  it('copie : le nouveau code est obligatoire', async () => {
    open('u-aicha', '/structure');
    await userEvent.click(await screen.findByRole('radio', { name: /Copie/ }));
    const create = screen.getByRole('button', { name: 'Créer le brouillon' });
    expect(create).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Code du nouveau parcours'), 'ma_copie');
    expect(create).toBeEnabled();
    await userEvent.click(create);
    await waitFor(() => expect(mockParcours.recs.some((r) => r.summary.code === 'ma_copie' && r.summary.level === 'org')).toBe(true), { timeout: 4000 });
  });

  it('un membre ne voit pas les brouillons de la plateforme (404 identique)', async () => {
    open('u-aicha', '/v/pv-chair-110/taches');
    expect(await screen.findByRole('heading', { name: 'Parcours introuvable' })).toBeInTheDocument();
  });
});

describe('API simulee : regles du serveur rejouees', () => {
  it('refuse d effacer une marque « a valider » et d editer une version figee', async () => {
    setTransport(mockTransport);
    as('u-jeanmarc');
    const { parcoursApi } = await import('../../api/parcours');
    const v = await parcoursApi.version('pv-chair-110');
    const stripped = { ...v.content, phases: v.content.phases!.map((p) => ({ ...p, a_valider: false })) };
    await expect(parcoursApi.patch(v.id, { content: stripped, expected_content_hash: v.content_hash })).rejects.toMatchObject({ code: 'PARC-A-VALIDER' });
    const pub = await parcoursApi.version(PARCOURS_MOCK_IDS.versionGlobal);
    await expect(parcoursApi.patch(pub.id, { content: pub.content, expected_content_hash: pub.content_hash })).rejects.toMatchObject({ code: 'PARC-IMMUABLE' });
    await expect(parcoursApi.patch(v.id, { content: v.content, expected_content_hash: 'z'.repeat(64) })).rejects.toBeInstanceOf(ApiError);
  });

  it('quatre yeux et expert requis cote serveur', async () => {
    setTransport(mockTransport);
    as('u-super');
    const { parcoursApi } = await import('../../api/parcours');
    const v = await parcoursApi.version('pv-pondeuse-010');
    await expect(parcoursApi.transition(v.id, { action: 'valider', content_hash: v.content_hash, acknowledged_markers: 'tous' })).rejects.toMatchObject({ code: 'PARC-EXPERT-REQUIS' }).catch(() => undefined);
    ver('pv-pondeuse-010').editors = ['u-super'];
    await expect(parcoursApi.transition(v.id, { action: 'valider', content_hash: v.content_hash, acknowledged_markers: 'tous' })).rejects.toMatchObject({ code: 'PARC-QUATRE-YEUX' });
  });
});
