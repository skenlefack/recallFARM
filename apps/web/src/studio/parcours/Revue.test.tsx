/** Corrections de la revue de WEB-PARC-01 (B1 a B3, C1 a C15) : un test par point. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { setTransport, type Transport } from '../../api/client';
import { allPages, parcoursApi } from '../../api/parcours';
import { session } from '../../api/session';
import AdminApp from '../../admin/AdminApp';
import { mockTransport } from '../../mocks/server';
import { PARCOURS_MOCK_IDS, mockParcours, resetParcoursMock } from '../../mocks/parcours';
import { renderApp } from '../../test/utils';
import ParcoursRoutes from './index';

vi.setConfig({ testTimeout: 30_000 });

const as = (id: string) => session.setTokens(`mock-at.${id}.1`, `mock-rt.${id}.1`, 'login');
const ver = (id: string) => mockParcours.recs.flatMap((r) => r.versions).find((v) => v.id === id)!;
const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

function open(user: string, path: string, transport: Transport = mockTransport) {
  setTransport(transport);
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

describe('B1 · lien vers la vue Structure (WEB-PARC-02)', () => {
  it('suit le lien depuis le studio jusqu a la vraie vue OrgParcours', async () => {
    setTransport(mockTransport);
    as('u-aicha');
    renderApp(
      <Routes>
        <Route path="/admin/*" element={<AdminApp />} />
      </Routes>,
      '/admin/studio/parcours/structure',
    );
    const link = await screen.findByRole('link', { name: 'Modifier les verrous (vue Structure)' });
    expect(link).toHaveAttribute('href', '/admin/parcours');
    await userEvent.click(link);
    // la table des verrous est celle de LocksCard (OrgParcours), pas celle, en lecture, du studio
    expect(await screen.findByRole('table', { name: 'Verrous par réglage' })).toBeInTheDocument();
  });
});

describe('B2 · droits cote serveur', () => {
  it('administrateur plateforme sans attestation : PARC-EXPERT-REQUIS ; editeur : PARC-QUATRE-YEUX', async () => {
    setTransport(mockTransport);
    as('u-admin2');
    const v = await parcoursApi.version('pv-pondeuse-010');
    await expect(parcoursApi.transition(v.id, { action: 'valider', content_hash: v.content_hash, acknowledged_markers: 'tous' })).rejects.toMatchObject({ code: 'PARC-EXPERT-REQUIS' });
    session.clear();
    as('u-mbarga');
    ver('pv-pondeuse-010').editors = ['u-mbarga'];
    await expect(parcoursApi.transition(v.id, { action: 'valider', content_hash: v.content_hash, acknowledged_markers: 'tous' })).rejects.toMatchObject({ code: 'PARC-QUATRE-YEUX' });
  });

  it('marque a_valider retiree par l auteur : PARC-PROVENANCE (contrat), jamais PARC-A-VALIDER', async () => {
    setTransport(mockTransport);
    as('u-jeanmarc');
    const v = await parcoursApi.version('pv-chair-110');
    const stripped = { ...v.content, milestones: v.content.milestones!.map((m) => ({ ...m, a_valider: false })) };
    await expect(parcoursApi.patch(v.id, { content: stripped, expected_content_hash: v.content_hash })).rejects.toMatchObject({ code: 'PARC-PROVENANCE' });
  });
});

describe('C1 · pas des parametres (entier >= 1)', () => {
  it('champ « Pas » entier pour integer, decimal et money, avec aide par type ; un decimal est refuse', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/parametres');
    await userEvent.click(await screen.findByRole('button', { name: "Modifier Prix d'un poussin" }));
    const panel = await screen.findByRole('region', { name: /Modifier ·/ });
    const step = within(panel).getByLabelText('Pas');
    expect(step).toHaveAccessibleDescription(/unité mineure/);
    await userEvent.type(step, '50');
    await userEvent.type(step, '.5');
    await waitFor(() => expect(ver('pv-chair-110').content.params!.find((p) => p.code === 'prix_poussin')!.step).toBe(50), { timeout: 15_000 });
    expect(Number.isInteger(ver('pv-chair-110').content.params!.find((p) => p.code === 'prix_poussin')!.step)).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Modifier Densité en fin de bande' }));
    const d = await screen.findByRole('region', { name: /Modifier · Densité/ });
    expect(within(d).getByLabelText('Pas')).toHaveAccessibleDescription(/millièmes/);
  });
});

describe('C2 · soumettre / contrôler sur un brouillon non enregistré', () => {
  it('interrompt et dit pourquoi : aucune transition ni controle envoyé', async () => {
    const calls: string[] = [];
    const t: Transport = (m, u, i) => {
      calls.push(`${m} ${u}`);
      return m === 'PATCH' ? Promise.reject(new TypeError('offline')) : mockTransport(m, u, i);
    };
    open('u-jeanmarc', '/v/pv-chair-110/taches', t);
    await screen.findByRole('table', { name: 'Modèles de tâches' });
    await userEvent.click(screen.getByRole('button', { name: 'Descendre Laver et désinfecter le bâtiment' }));
    await userEvent.click(screen.getByRole('button', { name: 'Soumettre à la relecture' }));
    expect(await screen.findByText('Le brouillon n’a pas pu être enregistré : l’action est interrompue.', {}, { timeout: 15_000 })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Contrôler' }));
    await waitFor(() => expect(screen.getAllByText('Le brouillon n’a pas pu être enregistré : l’action est interrompue.').length).toBeGreaterThan(0));
    expect(calls.some((c) => /transitions|\/validate/.test(c))).toBe(false);
    expect(ver('pv-chair-110').status).toBe('brouillon');
  });
});

describe('C3 · enregistrement a la fermeture', () => {
  it('démontage : ce qui n est pas enregistré part avant de s en aller', async () => {
    const { unmount } = open('u-jeanmarc', '/v/pv-chair-110/taches');
    await screen.findByRole('table', { name: 'Modèles de tâches' });
    const first = ver('pv-chair-110').content.tasks![0].code;
    await userEvent.click(screen.getByRole('button', { name: 'Descendre Laver et désinfecter le bâtiment' }));
    unmount(); // avant le delai d'enregistrement automatique
    await waitFor(() => expect(ver('pv-chair-110').content.tasks![1].code).toBe(first), { timeout: 15_000 });
  });

  it('changement de route (retour à la liste) : le brouillon est enregistré', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/taches');
    await screen.findByRole('table', { name: 'Modèles de tâches' });
    const first = ver('pv-chair-110').content.tasks![0].code;
    await userEvent.click(screen.getByRole('button', { name: 'Descendre Laver et désinfecter le bâtiment' }));
    await userEvent.click(screen.getByRole('link', { name: /Retour à la liste des parcours/ }));
    await screen.findByRole('table');
    await waitFor(() => expect(ver('pv-chair-110').content.tasks![1].code).toBe(first), { timeout: 15_000 });
  });

  it('beforeunload : confirmation tant que non enregistré, plus ensuite', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/taches');
    await screen.findByRole('table', { name: 'Modèles de tâches' });
    const ev = () => {
      const e = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(ev()).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Descendre Laver et désinfecter le bâtiment' }));
    expect(ev()).toBe(true);
    await screen.findByText('Enregistré', {}, { timeout: 15_000 });
    expect(ev()).toBe(false);
  });
});

describe('C4 · « Voir les changements »', () => {
  async function conflict() {
    open('u-jeanmarc', '/v/pv-chair-110/taches');
    await screen.findByRole('table', { name: 'Modèles de tâches' });
    const v = ver('pv-chair-110');
    const serverFirst = v.content.tasks![0].code;
    v.content = { ...v.content, lead_days: 9 };
    v.content_hash = 'f'.repeat(64);
    await userEvent.click(screen.getByRole('button', { name: 'Descendre Laver et désinfecter le bâtiment' }));
    await screen.findByText('Ce brouillon a changé depuis votre ouverture.', {}, { timeout: 15_000 });
    await userEvent.click(screen.getByRole('button', { name: 'Voir les changements' }));
    return serverFirst;
  }

  it('demande confirmation, propose une copie locale ; « Garder mon texte » ne change rien', async () => {
    await conflict();
    const dlg = await screen.findByRole('dialog', { name: 'Recharger la version du serveur ?' });
    expect(within(dlg).getByRole('button', { name: 'Copier mon brouillon (JSON)' })).toBeInTheDocument();
    await userEvent.click(within(dlg).getByRole('button', { name: 'Garder mon texte' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('Ce brouillon a changé depuis votre ouverture.')).toBeInTheDocument();
    // l'ordre local (modifie) est toujours affiche : la premiere ligne n'est plus celle du serveur
    expect(screen.getAllByRole('row')[1]).not.toHaveTextContent('Laver et désinfecter le bâtiment');
  });

  it('apres confirmation, le document affiché devient celui du serveur', async () => {
    await conflict();
    const dlg = await screen.findByRole('dialog');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Recharger' }));
    await waitFor(() => expect(screen.queryByText('Ce brouillon a changé depuis votre ouverture.')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getAllByRole('row')[1]).toHaveTextContent('Laver et désinfecter le bâtiment'));
    await userEvent.click(screen.getByRole('link', { name: /^Général/ }));
    expect(await screen.findByLabelText('Rappels de préparation (jours avant le départ)')).toHaveValue(9);
  });
});

describe('C5 · refus du serveur', () => {
  it('413 : le message du serveur est affiché, avec rechargement proposé', async () => {
    const t: Transport = (m, u, i) => (m === 'PATCH' ? json(413, { error: { code: 'PARC-TAILLE', message: 'Le parcours dépasse 256 Kio.' } }) : mockTransport(m, u, i));
    open('u-jeanmarc', '/v/pv-chair-110/taches', t);
    await screen.findByRole('table', { name: 'Modèles de tâches' });
    await userEvent.click(screen.getByRole('button', { name: 'Descendre Laver et désinfecter le bâtiment' }));
    const alert = await screen.findByText(/Le parcours dépasse 256 Kio\./, {}, { timeout: 15_000 });
    expect(alert.closest('[role="alert"]')).toHaveTextContent('L’enregistrement a échoué.');
    expect(screen.getByRole('button', { name: 'Recharger la version du serveur' })).toBeInTheDocument();
  });

  it('422 de validation : message du serveur affiché', async () => {
    const t: Transport = (m, u, i) => (m === 'PATCH' ? json(422, { error: { code: 'VALIDATION_ERROR', message: 'Champ day hors bornes.' } }) : mockTransport(m, u, i));
    open('u-jeanmarc', '/v/pv-chair-110/taches', t);
    await screen.findByRole('table', { name: 'Modèles de tâches' });
    await userEvent.click(screen.getByRole('button', { name: 'Descendre Laver et désinfecter le bâtiment' }));
    expect(await screen.findByText(/Champ day hors bornes\./, {}, { timeout: 15_000 })).toBeInTheDocument();
  });
});

describe('C6 · points a valider : MarkerRef et jalons', () => {
  it('la liste montre les jalons, et la validation envoie des MarkerRef {list, code}', async () => {
    // chair 1.1.0 passe en revision, sans erreur du moteur
    const v = ver('pv-chair-110');
    v.status = 'en_revision';
    v.content.params!.find((p) => p.code === 'densite_finale')!.default = 12;
    v.content.params!.find((p) => p.code === 'age_vente_j')!.max = 44;
    v.content.params!.find((p) => p.code === 'age_vente_j')!.default = 44;
    v.content_hash = 'a'.repeat(64);
    const bodies: { acknowledged_markers?: unknown }[] = [];
    const t: Transport = (m, u, i) => {
      if (m === 'POST' && u.endsWith('/transitions') && typeof i.body === 'string') bodies.push(JSON.parse(i.body));
      return mockTransport(m, u, i);
    };
    open('u-mbarga', '/v/pv-chair-110/relecture', t);
    expect(await screen.findByRole('heading', { name: /Points à valider · \d+/ })).toBeInTheDocument();
    expect(screen.getByText('Jalon')).toBeInTheDocument();
    expect(screen.getByText('Jalon de vente')).toBeInTheDocument();
    // lisible : « jour 45 · décalage permis (j) 3 », pas « day 45 · max_shift_days 3 »
    expect(screen.getByText(/jour 45 · décalage permis \(j\) 3/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Tout confirmer' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Valider cette version' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Valider cette version' }));
    await waitFor(() => expect(bodies.length).toBe(1), { timeout: 15_000 });
    const ack = bodies[0].acknowledged_markers as { list: string | null; code: string | null }[];
    expect(ack).toContainEqual({ list: 'milestones', code: 'jalon_vente' });
    expect(ack).toContainEqual({ list: null, code: null });
    expect(ack.every((r) => typeof r === 'object' && 'list' in r && 'code' in r)).toBe(true);
    await waitFor(() => expect(ver('pv-chair-110').status).toBe('valide'), { timeout: 15_000 });
  });

  it('signale l ecart entre le compte du serveur et la liste affichée', async () => {
    const t: Transport = async (m, u, i) => {
      const r = await mockTransport(m, u, i);
      if (m === 'GET' && /parcours-versions\/pv-pondeuse-010$/.test(u)) {
        const b = (await r.json()) as Record<string, unknown>;
        return new Response(JSON.stringify({ ...b, markers: 5 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return r;
    };
    open('u-mbarga', '/v/pv-pondeuse-010/relecture', t);
    expect(await screen.findByText(/Le serveur compte 5 point\(s\) à valider, la liste en montre 2/)).toBeInTheDocument();
  });
});

describe('C7 · decision fondee sur allowed_actions', () => {
  it('un non-editeur dont `valider` est absent n a pas le message des quatre yeux', async () => {
    const t: Transport = async (m, u, i) => {
      const r = await mockTransport(m, u, i);
      if (m === 'GET' && /parcours-versions\/pv-pondeuse-010$/.test(u)) {
        const b = (await r.json()) as { allowed_actions: string[] };
        return new Response(JSON.stringify({ ...b, allowed_actions: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return r;
    };
    open('u-mbarga', '/v/pv-pondeuse-010/relecture', t);
    expect(await screen.findByText('Votre rôle ne permet pas de décider sur cette version.')).toBeInTheDocument();
    expect(screen.queryByText(/Vous avez modifié cette version/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Valider cette version' })).not.toBeInTheDocument();
  });

  it('« Valider » reste inactif tant que les controles du moteur chargent', async () => {
    const t: Transport = (m, u, i) => (u.endsWith('/validate') ? new Promise(() => undefined) : mockTransport(m, u, i));
    open('u-mbarga', '/v/pv-pondeuse-010/relecture', t);
    await screen.findByRole('heading', { name: 'Points à valider · 2' });
    await userEvent.click(screen.getByRole('button', { name: 'Tout confirmer' }));
    expect(screen.getByRole('button', { name: 'Valider cette version' })).toBeDisabled();
  });
});

describe('C8 · budget : calcul du moteur (ENGINES §9.10)', () => {
  it('prix manquant dans la devise : lignes et totaux nuls, jamais un faux total', async () => {
    const d = ver('pv-chair-110').content;
    d.params!.find((p) => p.code === 'prix_vente_poulet')!.by_currency = { EUR: { default: 4 } };
    open('u-jeanmarc', '/v/pv-chair-110/budget');
    const prev = await screen.findByRole('region', { name: 'Aperçu du budget' });
    await userEvent.selectOptions(within(prev).getByLabelText('Devise de l’aperçu'), 'XAF');
    expect(within(prev).getByText('Prix manquant dans cette devise : vente.')).toBeInTheDocument();
    const dd = prev.querySelectorAll('dd');
    expect([...dd].every((x) => x.textContent === '—')).toBe(true);
  });
});

describe('C9 · controles des phases', () => {
  it('dit le trou entre deux phases et le depart different de -lead_days', async () => {
    const d = ver('pv-chair-110').content;
    d.phases = d.phases!.filter((p) => p.code !== 'croissance'); // J14-J34 retire : trou
    d.lead_days = 10; // la premiere phase commence a J-21
    open('u-jeanmarc', '/v/pv-chair-110/phases');
    expect(await screen.findByText(/Trou entre les phases demarrage et finition : J14 à J34/)).toBeInTheDocument();
    expect(screen.getByText(/La première phase \(preparation\) commence à J-21 ; elle devrait commencer à J-10/)).toBeInTheDocument();
  });
});

describe('C10 · pagination', () => {
  it('allPages suit next_cursor jusqu au bout', async () => {
    const pages: Record<string, { data: number[]; next_cursor: string | null }> = { '': { data: [1, 2], next_cursor: 'a' }, a: { data: [3], next_cursor: 'b' }, b: { data: [4], next_cursor: null } };
    expect(await allPages((c) => Promise.resolve(pages[c ?? '']))).toEqual([1, 2, 3, 4]);
  });

  it('la liste affiche plus de 50 parcours (2e page)', async () => {
    const base = mockParcours.recs[0];
    for (let i = 0; i < 55; i++) mockParcours.recs.push({ summary: { ...base.summary, id: `extra-${i}`, code: `extra_${i}`, title: `Parcours extra ${i}` }, versions: [] });
    open('u-jeanmarc', '');
    await screen.findByRole('table');
    await waitFor(() => expect(screen.getAllByRole('row').length).toBe(1 + 8 + 55));
    expect(screen.getByText('Parcours extra 54')).toBeInTheDocument();
  });

  it('l historique est exporté en entier (au-delà d une page)', async () => {
    const list = mockParcours.history.get('pv-chair-110')!;
    for (let i = 0; i < 70; i++) list.push({ ...list[0], id: `h-${i}` });
    const hist = await (async () => {
      setTransport(mockTransport);
      as('u-jeanmarc');
      return parcoursApi.historyAll('pv-chair-110');
    })();
    expect(hist).toHaveLength(71);
  });
});

describe('C11 · derivation : Structure de l appelant', () => {
  it('le corps porte organisation_id de l adhesion administrateur ; refuse sans', async () => {
    const bodies: Record<string, unknown>[] = [];
    const t: Transport = (m, u, i) => {
      if (m === 'POST' && /\/studio\/parcours$/.test(u) && typeof i.body === 'string') bodies.push(JSON.parse(i.body));
      return mockTransport(m, u, i);
    };
    mockParcours.recs.splice(mockParcours.recs.findIndex((r) => r.summary.id === PARCOURS_MOCK_IDS.parcoursOrg), 1);
    open('u-aicha', '/structure', t);
    await userEvent.click(await screen.findByRole('button', { name: 'Créer le brouillon' }));
    await waitFor(() => expect(bodies.length).toBe(1), { timeout: 15_000 });
    expect(bodies[0]).toMatchObject({ level: 'org', mode: 'surcharge', organisation_id: expect.stringMatching(/\S/) });
    // cote serveur : une derivation org sans la Structure de l'appelant est refusee
    await expect(parcoursApi.create({ id: crypto.randomUUID(), level: 'org', mode: 'copie', code: 'sans_org', title: 'Sans org', source_version_id: PARCOURS_MOCK_IDS.versionGlobal })).rejects.toMatchObject({ status: 422 });
  });
});

describe('C14 · libelles', () => {
  it('auteur par nom pour soi, « un autre auteur » sinon ; entité traduite', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/taches');
    await screen.findByRole('table', { name: 'Modèles de tâches' });
    // le mock a pour auteur u-jeanmarc : « Jean-Marc » est affiché, jamais l'identifiant
    expect(screen.getByText('Auteur : Jean-Marc')).toBeInTheDocument();
    expect(screen.queryByText(/u-jeanmarc/)).not.toBeInTheDocument();
    expect(screen.getByText(/· lots ·/)).toBeInTheDocument();
    expect(screen.queryByText(/\bbatch\b/)).not.toBeInTheDocument();
  });
  it('un autre auteur n est pas montré par identifiant', async () => {
    open('u-admin2', '/v/pv-chair-110/taches');
    expect(await screen.findByText('Auteur : un autre auteur')).toBeInTheDocument();
  });
});

describe('C15 · reordonner dans une liste filtree', () => {
  it('echange avec le voisin VISIBLE et garde le focus en bout de liste', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/taches');
    await screen.findByRole('table', { name: 'Modèles de tâches' });
    // filtre « Préparation » : 2 tâches visibles (lavage, prechauffage) ; les autres sont masquées
    await userEvent.click(screen.getByRole('button', { name: 'Préparation' }));
    const codes = () => ver('pv-chair-110').content.tasks!.map((t) => t.code);
    expect(codes().slice(0, 2)).toEqual(['lavage_desinfection', 'prechauffage']);
    const down = screen.getByRole('button', { name: 'Descendre Laver et désinfecter le bâtiment' });
    down.focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(codes().slice(0, 2)).toEqual(['prechauffage', 'lavage_desinfection']));
    // la tâche est maintenant la dernière VISIBLE : « Descendre » est inactif, le focus passe à « Monter » de la même ligne
    await waitFor(() => expect(screen.getByRole('button', { name: 'Monter Laver et désinfecter le bâtiment' })).toHaveFocus());
    expect(screen.getByRole('button', { name: 'Descendre Laver et désinfecter le bâtiment' })).toBeDisabled();
    // un second clic sur « Descendre » (désormais inactif) ne déplace rien au-delà de la liste visible
    fireEvent.click(screen.getByRole('button', { name: 'Descendre Laver et désinfecter le bâtiment' }));
    expect(codes().slice(0, 2)).toEqual(['prechauffage', 'lavage_desinfection']);
  });

  it('avec une tache masquee entre deux visibles : l echange saute la masquee', async () => {
    const d = ver('pv-chair-110').content;
    const t = d.tasks!;
    // x1 et x2 sans phase, separees par une tache de la phase « demarrage » (masquee par le filtre « Sans phase »)
    d.tasks = [{ ...t[0], code: 'x1', phase: undefined }, t[2], { ...t[0], code: 'x2', phase: undefined }, t[0], ...t.slice(3)].map((x, i) => (i === 3 ? { ...x, code: 'x3' } : x));
    open('u-jeanmarc', '/v/pv-chair-110/taches');
    await screen.findByRole('table', { name: 'Modèles de tâches' });
    await userEvent.click(screen.getByRole('button', { name: 'Sans phase' }));
    const codes = () => ver('pv-chair-110').content.tasks!.map((x) => x.code).slice(0, 4);
    const downs = screen.getAllByRole('button', { name: /^Descendre /, hidden: false });
    await userEvent.click(downs[0]);
    // x1 (visible) a echange avec le voisin visible x2 : la tâche masquée de la phase demarrage ne bouge pas de place relative
    await waitFor(() => expect(codes()).toEqual(['x2', t[2].code, 'x1', 'x3']));
  });
});

describe('suggestions', () => {
  it('refus de decocher la derniere source : annoncé', async () => {
    open('u-jeanmarc', '/v/pv-chair-110/taches?edit=lavage_desinfection');
    const panel = await screen.findByRole('region', { name: /Modifier ·/ });
    await userEvent.click(within(panel).getByRole('checkbox', { name: 'estimation_marche' }));
    expect(await within(panel).findByText('Un élément cite au moins une source : celle-ci ne peut pas être décochée.')).toBeInTheDocument();
    expect(ver('pv-chair-110').content.tasks![0].sources).toEqual(['estimation_marche']);
  });
});

describe('Q-MP04-03 · quatre yeux selon le niveau', () => {
  it('org : l administrateur auteur PEUT publier apres validation par un expert non editeur ; global : un editeur ne publie jamais', async () => {
    setTransport(mockTransport);
    // surcharge org : validee par un expert (u-mbarga, non editeur), auteur = administrateur de Structure
    const o = ver(PARCOURS_MOCK_IDS.versionOrg);
    o.editors = ['u-aicha'];
    o.author_id = 'u-aicha';
    o.status = 'en_revision';
    as('u-aicha');
    const asAdmin = await parcoursApi.version(o.id);
    expect(asAdmin.allowed_actions).not.toContain('valider'); // l'auteur ne valide jamais
    session.clear();
    as('u-mbarga');
    const asExpert = await parcoursApi.version(o.id);
    expect(asExpert.allowed_actions).toContain('valider');
    const validated = await parcoursApi.transition(o.id, { action: 'valider', content_hash: asExpert.content_hash, acknowledged_markers: 'tous' });
    expect(validated.status).toBe('valide');
    session.clear();
    as('u-aicha');
    const toPublish = await parcoursApi.version(o.id);
    expect(toPublish.allowed_actions).toContain('publier');
    const published = await parcoursApi.transition(o.id, { action: 'publier', content_hash: toPublish.content_hash, upgrade: 'nouveaux_lots' });
    expect(published.status).toBe('publie');
    // global : l'editeur publieur est refuse (quatre yeux), meme avec le role publieur
    const g = ver('pv-local-100');
    g.editors = ['u-mbarga'];
    session.clear();
    as('u-mbarga');
    await expect(parcoursApi.transition(g.id, { action: 'publier', content_hash: g.content_hash, upgrade: 'nouveaux_lots' })).rejects.toMatchObject({ code: 'PARC-QUATRE-YEUX' });
    // et valider reste refuse a l'editeur, a tout niveau
    o.status = 'en_revision';
    o.editors = ['u-mbarga'];
    await expect(parcoursApi.transition(o.id, { action: 'valider', content_hash: o.content_hash, acknowledged_markers: 'tous' })).rejects.toMatchObject({ code: 'PARC-QUATRE-YEUX' });
  });
});

describe('suggestions : presse-papiers et reprise de l enregistrement', () => {
  it('presse-papiers refuse : message et repli par telechargement JSON', async () => {
    const clip = { writeText: vi.fn().mockRejectedValue(new Error('denied')) };
    Object.defineProperty(navigator, 'clipboard', { value: clip, configurable: true });
    const create = vi.fn(() => 'blob:x');
    (URL as unknown as { createObjectURL: unknown }).createObjectURL = create;
    (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    open('u-jeanmarc', '/v/pv-chair-110/taches');
    await screen.findByRole('table', { name: 'Modèles de tâches' });
    const v = ver('pv-chair-110');
    v.content_hash = 'f'.repeat(64);
    await userEvent.click(screen.getByRole('button', { name: 'Descendre Laver et désinfecter le bâtiment' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Voir les changements' }, { timeout: 15_000 }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Copier mon brouillon (JSON)' }));
    expect(await screen.findByText('Copie impossible : le contenu a été téléchargé en fichier JSON.')).toBeInTheDocument();
    expect(create).toHaveBeenCalled();
    expect(click).toHaveBeenCalled();
    click.mockRestore();
  });

  it('flush : retente une fois si l utilisateur a tape pendant l enregistrement (deterministe : requete retenue par une porte)', async () => {
    let patches = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const t: Transport = async (m, u, i) => {
      if (m === 'PATCH') {
        patches++;
        if (patches === 1) await gate; // la premiere requete reste en vol jusqu'a ce que le test la libere
      }
      return mockTransport(m, u, i);
    };
    const p = ver('pv-chair-110').content.params!;
    p.find((x) => x.code === 'densite_finale')!.default = 12;
    p.find((x) => x.code === 'age_vente_j')!.max = 44;
    p.find((x) => x.code === 'age_vente_j')!.default = 44;
    ver('pv-chair-110').content_hash = 'a'.repeat(64);
    open('u-jeanmarc', '/v/pv-chair-110/taches', t);
    await screen.findByRole('table', { name: 'Modèles de tâches' });
    await userEvent.click(screen.getByRole('button', { name: 'Descendre Laver et désinfecter le bâtiment' }));
    await userEvent.click(screen.getByRole('button', { name: 'Soumettre à la relecture' }));
    await waitFor(() => expect(patches).toBe(1)); // enregistrement en vol
    await userEvent.click(screen.getByRole('button', { name: 'Descendre Laver et désinfecter le bâtiment' })); // frappe pendant l'enregistrement
    release();
    await waitFor(() => expect(ver('pv-chair-110').status).toBe('en_revision'), { timeout: 10_000 });
    expect(patches).toBeGreaterThanOrEqual(2);
  });
});
