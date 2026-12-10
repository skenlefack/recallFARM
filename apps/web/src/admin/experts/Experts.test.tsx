import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setTransport, type Transport } from '../../api/client';
import { mockTransport } from '../../mocks/server';
import { resetParcoursMock } from '../../mocks/parcours';
import { expectNoSeriousViolations } from '../../test/a11y';
import { failingTransport, login, logout, openAdmin } from '../testkit';
import { maxExpiry, validateAttest } from './logic';

vi.setConfig({ testTimeout: 15_000 });

beforeEach(resetParcoursMock);
afterEach(logout);

const PERSON = '66666666-6666-4666-8666-666666666666';

describe('Attestations d\'expert : liste (WEB-PARC-02, SEC-PARC-07)', () => {
  it('liste les attestations avec statut, echeance proche, motif de retrait, et passe axe', async () => {
    login('u-super');
    const { container } = openAdmin('/admin/experts');
    expect(await screen.findByText('Dr Aline Ngono')).toBeInTheDocument();
    const rose = screen.getByText('Dr Rose Atangana').closest('tr') as HTMLElement;
    expect(within(rose).getByText(/Expire dans 12 j/)).toBeInTheDocument();
    const biyong = screen.getByText('X. Biyong').closest('tr') as HTMLElement;
    expect(within(biyong).getByText('Retirée')).toBeInTheDocument();
    expect(within(biyong).getByText(/Justificatif falsifié/)).toBeInTheDocument();
    expect(within(biyong).queryByRole('button', { name: /Retirer/ })).not.toBeInTheDocument();
    const kouam = screen.getByText('Dr Kouam Fotso').closest('tr') as HTMLElement;
    expect(within(kouam).getByText('Expirée')).toBeInTheDocument();
    expect(within(screen.getByText('Paul Tchoffo').closest('tr') as HTMLElement).getByText('Coop. avicole du Centre')).toBeInTheDocument();
    await expectNoSeriousViolations(container);
  });

  it('filtre par statut', async () => {
    login('u-super');
    openAdmin('/admin/experts');
    await screen.findByText('Dr Aline Ngono');
    await userEvent.click(screen.getByRole('button', { name: 'Expirée' }));
    expect(await screen.findByText('Dr Kouam Fotso')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Dr Aline Ngono')).not.toBeInTheDocument());
  });

  it('un compte sans role platform_admin ne voit pas l\'ecran et aucune requete n\'est envoyee', async () => {
    login('u-jeanmarc'); // param_author seulement
    const spy: Transport = vi.fn(mockTransport);
    setTransport(spy);
    openAdmin('/admin/experts');
    expect(await screen.findByText('Accès réservé')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Attester un expert' })).not.toBeInTheDocument();
    const calls = (spy as unknown as { mock: { calls: string[][] } }).mock.calls.map((c) => c[1]);
    expect(calls.some((u) => u.includes('expert-attestations'))).toBe(false);
  });

  it('erreur serveur : message et Reessayer', async () => {
    login('u-super');
    setTransport(failingTransport);
    openAdmin('/admin/experts');
    expect(await screen.findByRole('button', { name: /Réessayer/ })).toBeInTheDocument();
  });

  it('etat vide', async () => {
    login('u-super');
    setTransport((m, u, i) => (u.includes('expert-attestations') ? Promise.resolve(new Response(JSON.stringify({ data: [], next_cursor: null }), { status: 200 })) : mockTransport(m, u, i)));
    openAdmin('/admin/experts');
    expect(await screen.findByText('Aucune attestation')).toBeInTheDocument();
  });
});

describe('Attester (quatre yeux, justificatif masque, accord de diffusion)', () => {
  async function openDialog() {
    login('u-super');
    openAdmin('/admin/experts');
    await screen.findByText('Dr Aline Ngono');
    await userEvent.click(screen.getByRole('button', { name: 'Attester un expert' }));
    return screen.findByRole('dialog', { name: 'Attester un expert' });
  }
  async function pick(dlg: HTMLElement, term: string, name: string) {
    await userEvent.type(within(dlg).getByLabelText(/Rechercher un compte/), term);
    await userEvent.click(within(dlg).getByRole('button', { name: 'Chercher' }));
    await userEvent.click(await within(dlg).findByRole('radio', { name: new RegExp(name) }));
  }
  async function fill(dlg: HTMLElement, cred = 'ONVC-4821') {
    await pick(dlg, 'essomba', 'Dr Marie Essomba');
    await userEvent.type(within(dlg).getByLabelText(/Pays/), 'CM');
    await userEvent.type(within(dlg).getByLabelText(/Numéro du justificatif/), cred);
  }

  it('recherche de compte : resultats minimaux (nom, pays, fin du numero), aucun e-mail', async () => {
    const dlg = await openDialog();
    await userEvent.type(within(dlg).getByLabelText(/Rechercher un compte/), 'essomba');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Chercher' }));
    const hit = await within(dlg).findByRole('radio', { name: /Marc Essomba/ });
    expect(hit.closest('label')).toHaveTextContent('déjà attesté');
    expect(dlg.textContent).toContain('+237 6•• •• •• 01');
    expect(dlg.textContent).not.toMatch(/@/);
  });

  it('refuse son propre compte avant tout envoi : aucun POST n\'est emis', async () => {
    login('u-super');
    const spy = vi.fn(mockTransport);
    setTransport(spy);
    openAdmin('/admin/experts');
    await screen.findByText('Dr Aline Ngono');
    await userEvent.click(screen.getByRole('button', { name: 'Attester un expert' }));
    const dlg = await screen.findByRole('dialog', { name: 'Attester un expert' });
    await pick(dlg, 'super', 'Super admin'); // le compte du hit porte l'identifiant de la session
    await userEvent.type(within(dlg).getByLabelText(/Pays/), 'CM');
    await userEvent.type(within(dlg).getByLabelText(/Numéro du justificatif/), 'ONVC-4821');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Attester' }));
    expect(await within(dlg).findByText('Vous ne pouvez pas attester votre propre compte : demandez à un autre administrateur.')).toBeInTheDocument();
    expect(spy.mock.calls.filter((c) => c[0] === 'POST' && c[1].includes('expert-attestations'))).toHaveLength(0);
  });

  it('le serveur refuse l\'auto-attribution (PARC-AUTO-ATTRIBUTION)', async () => {
    login('u-super');
    setTransport((m, u, i) => (m === 'POST' && u.endsWith('/admin/expert-attestations') ? Promise.resolve(new Response(JSON.stringify({ error: { code: 'PARC-AUTO-ATTRIBUTION', message: 'refus', details: { rule: 'PARC-AUTO-ATTRIBUTION' } } }), { status: 422 })) : mockTransport(m, u, i)));
    openAdmin('/admin/experts');
    await screen.findByText('Dr Aline Ngono');
    await userEvent.click(screen.getByRole('button', { name: 'Attester un expert' }));
    const dlg = await screen.findByRole('dialog', { name: 'Attester un expert' });
    await fill(dlg);
    await userEvent.click(within(dlg).getByRole('button', { name: 'Attester' }));
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('Vous ne pouvez pas attester votre propre compte');
  });

  it('attribue ; le numero du justificatif n\'est jamais affiche ; l\'accord de diffusion est envoye', async () => {
    const bodies: Record<string, unknown>[] = [];
    login('u-super');
    setTransport((m, u, i) => {
      if (m === 'POST' && u.endsWith('/admin/expert-attestations') && typeof i.body === 'string') bodies.push(JSON.parse(i.body));
      return mockTransport(m, u, i);
    });
    const { container } = openAdmin('/admin/experts');
    await screen.findByText('Dr Aline Ngono');
    await userEvent.click(screen.getByRole('button', { name: 'Attester un expert' }));
    const dlg = await screen.findByRole('dialog', { name: 'Attester un expert' });
    await expectNoSeriousViolations(dlg);
    await fill(dlg);
    await userEvent.click(within(dlg).getByLabelText(/accepte que son nom/));
    await userEvent.click(within(dlg).getByRole('button', { name: 'Attester' }));
    expect(await screen.findByText('Attestation enregistrée.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ user_id: '66666666-6666-4666-8666-666666666666', country: 'CM', scope: 'plateforme', display_consent: true, credential_ref: 'ONVC-4821', quality: 'veterinaire' });
    expect(bodies[0].id).toMatch(/^[0-9a-f-]{36}$/);
    expect(bodies[0]).not.toHaveProperty('organisation_id');
    expect(container.ownerDocument.body.innerHTML).not.toContain('ONVC-4821');
  });

  it('B1 : champ masque par CSS sans type=password ni gestionnaire de mots de passe ; saisie, Annuler, reouverture : champ vide', async () => {
    const dlg = await openDialog();
    const cred = within(dlg).getByLabelText(/Numéro du justificatif/) as HTMLInputElement;
    expect(cred.type).toBe('text');
    expect(cred.getAttribute('autocomplete')).toBe('off');
    expect(cred.getAttribute('data-1p-ignore')).toBe('true');
    expect(cred.getAttribute('data-lpignore')).toBe('true');
    expect(cred.style.getPropertyValue('-webkit-text-security') || cred.getAttribute('style')).toMatch(/disc/);
    await userEvent.type(cred, 'SECRET-9999');
    await userEvent.type(within(dlg).getByLabelText(/Rechercher un compte/), 'essomba');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: 'Attester un expert' }));
    const again = await screen.findByRole('dialog', { name: 'Attester un expert' });
    expect((within(again).getByLabelText(/Numéro du justificatif/) as HTMLInputElement).value).toBe('');
    expect((within(again).getByLabelText(/Rechercher un compte/) as HTMLInputElement).value).toBe('');
    expect(document.body.innerHTML).not.toContain('SECRET-9999');
  });

  it('C1 : meme id pour rejouer exactement le meme contenu ; nouvel id si le contenu change ou apres fermeture', async () => {
    const ids: string[] = [];
    login('u-super');
    setTransport((m, u, i) => {
      if (m === 'POST' && u.endsWith('/admin/expert-attestations') && typeof i.body === 'string') {
        ids.push(JSON.parse(i.body).id);
        return Promise.resolve(new Response(JSON.stringify({ error: { code: 'SERVER_ERROR', message: 'Panne' } }), { status: 500 }));
      }
      return mockTransport(m, u, i);
    });
    openAdmin('/admin/experts');
    await screen.findByText('Dr Aline Ngono');
    await userEvent.click(screen.getByRole('button', { name: 'Attester un expert' }));
    let dlg = await screen.findByRole('dialog', { name: 'Attester un expert' });
    await fill(dlg);
    const submit = () => userEvent.click(within(dlg).getByRole('button', { name: 'Attester' }));
    await submit();
    await waitFor(() => expect(ids).toHaveLength(1));
    await submit();
    await waitFor(() => expect(ids).toHaveLength(2));
    expect(ids[1]).toBe(ids[0]); // meme contenu : rejeu idempotent
    await userEvent.type(within(dlg).getByLabelText(/Numéro du justificatif/), 'X');
    await submit();
    await waitFor(() => expect(ids).toHaveLength(3));
    expect(ids[2]).not.toBe(ids[0]); // contenu change : nouvel id
    await userEvent.click(within(dlg).getByRole('button', { name: 'Annuler' }));
    await userEvent.click(screen.getByRole('button', { name: 'Attester un expert' }));
    dlg = await screen.findByRole('dialog', { name: 'Attester un expert' });
    await fill(dlg);
    await submit();
    await waitFor(() => expect(ids).toHaveLength(4));
    expect(new Set(ids).size).toBe(3);
    expect(ids[3]).not.toBe(ids[0]);
  });

  it('portee Structure : exige l\'identifiant de la Structure', async () => {
    const dlg = await openDialog();
    await userEvent.click(within(dlg).getByRole('radio', { name: 'Une Structure' }));
    expect(within(dlg).getByLabelText('Identifiant de la Structure')).toBeInTheDocument();
    await pick(dlg, 'essomba', 'Dr Marie Essomba');
    await userEvent.type(within(dlg).getByLabelText(/Pays/), 'CM');
    await userEvent.type(within(dlg).getByLabelText(/Numéro du justificatif/), 'ABC');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Attester' }));
    expect(await within(dlg).findByText("Saisissez l'identifiant de la Structure (format UUID).")).toBeInTheDocument();
  });
});

describe('Validation locale', () => {
  const ok = { user_id: PERSON, quality: 'veterinaire' as const, country: 'CM', scope: 'plateforme' as const, organisation_id: '', credential_ref: 'ABC', expires_on: '2028-01-10', display_consent: false };
  it('echeance : passee, au-dela de 2 ans, format', () => {
    expect(validateAttest(ok, 'x', '2026-12-10')).toEqual({});
    expect(validateAttest({ ...ok, expires_on: '2026-12-10' }, 'x', '2026-12-10').expires_on).toBe('pexp.err.expires.past');
    expect(validateAttest({ ...ok, expires_on: '2028-12-11' }, 'x', '2026-12-10').expires_on).toBe('pexp.err.expires.max');
    expect(validateAttest({ ...ok, expires_on: '10/12/2028' }, 'x', '2026-12-10').expires_on).toBe('pexp.err.expires.format');
  });
  it('maxExpiry : deux ans, 29 fevrier ramene au 28', () => {
    expect(maxExpiry('2026-12-10')).toBe('2028-12-10');
    expect(maxExpiry('2024-02-29')).toBe('2026-02-28');
  });
  it('pays, justificatif, Structure', () => {
    const e = validateAttest({ ...ok, country: 'c', credential_ref: 'ab', scope: 'organisation', organisation_id: 'nope', user_id: 'nope' }, 'x', '2026-12-10');
    expect(Object.keys(e).sort()).toEqual(['country', 'credential_ref', 'organisation_id', 'user_id']);
  });
});

describe('Retirer avec motif et effets', () => {
  async function openRevoke() {
    login('u-super');
    openAdmin('/admin/experts');
    const row = (await screen.findByText('Paul Tchoffo')).closest('tr') as HTMLElement;
    await userEvent.click(within(row).getByRole('button', { name: "Retirer l'attestation de Paul Tchoffo" }));
    return screen.findByRole('dialog', { name: "Retirer l'attestation de Paul Tchoffo" });
  }

  it('motif obligatoire (10 caracteres), effets selon la fraude, puis statut Retiree', async () => {
    const dlg = await openRevoke();
    expect(within(dlg).getByText(/restent en vigueur/)).toBeInTheDocument();
    expect(await within(dlg).findByText(/Aucune version validée par cette personne/)).toBeInTheDocument();
    await userEvent.click(within(dlg).getByRole('button', { name: "Retirer l'attestation" }));
    expect(await within(dlg).findByText('Au moins 10 caractères.')).toBeInTheDocument();
    await userEvent.click(within(dlg).getByLabelText('Justificatif falsifié ou fraude'));
    expect(within(dlg).getByText(/seront suspendues et tout retour vers elles sera refusé/)).toBeInTheDocument();
    expect(await within(dlg).findByText(/1 version validée par cette personne sera suspendue/)).toBeInTheDocument();
    expect(within(dlg).getByText(/37 lots en cours sur 12 fermes/)).toBeInTheDocument();
    await userEvent.type(within(dlg).getByLabelText(/Motif/), 'Fin de mission à la coopérative');
    await userEvent.click(within(dlg).getByRole('button', { name: "Retirer l'attestation" }));
    expect(await screen.findByText('Attestation retirée.')).toBeInTheDocument();
    const row = (await screen.findByText('Paul Tchoffo')).closest('tr') as HTMLElement;
    await waitFor(() => expect(within(row).getByText('Retirée')).toBeInTheDocument());
    expect(within(row).getByText(/Fin de mission/)).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /Retirer/ })).not.toBeInTheDocument();
  });

  it('echec serveur : le dialogue reste ouvert avec le message', async () => {
    login('u-super');
    setTransport((m, u, i) => (u.endsWith('/revoke') ? Promise.resolve(new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Élément introuvable.' } }), { status: 404 })) : mockTransport(m, u, i)));
    openAdmin('/admin/experts');
    const row = (await screen.findByText('Paul Tchoffo')).closest('tr') as HTMLElement;
    await userEvent.click(within(row).getByRole('button', { name: /Retirer/ }));
    const dlg = await screen.findByRole('dialog');
    await userEvent.type(within(dlg).getByLabelText(/Motif/), 'Motif suffisamment long');
    await userEvent.click(within(dlg).getByRole('button', { name: "Retirer l'attestation" }));
    expect(await within(dlg).findByText('Élément introuvable.')).toBeInTheDocument();
  });
});

describe('Recherche de compte : 3 caracteres, numero masque conforme', () => {
  it('R5 : le bouton Chercher exige 3 caracteres', async () => {
    login('u-super');
    openAdmin('/admin/experts');
    await screen.findByText('Dr Aline Ngono');
    await userEvent.click(screen.getByRole('button', { name: 'Attester un expert' }));
    const dlg = await screen.findByRole('dialog', { name: 'Attester un expert' });
    await userEvent.type(within(dlg).getByLabelText(/Rechercher un compte/), 'es');
    expect(within(dlg).getByRole('button', { name: 'Chercher' })).toBeDisabled();
    await userEvent.type(within(dlg).getByLabelText(/Rechercher un compte/), 's');
    expect(within(dlg).getByRole('button', { name: 'Chercher' })).toBeEnabled();
  });

  it('R2 : un phone_masked hors motif du contrat n\'est pas affiche', async () => {
    login('u-super');
    setTransport((m, u, i) =>
      u.includes('/admin/accounts/search')
        ? Promise.resolve(new Response(JSON.stringify({ data: [{ id: '88888888-8888-4888-8888-888888888888', display_name: 'Dr Test', phone_masked: '+237690000042', country: 'CM' }, { id: '99999999-9999-4999-8999-999999999999', display_name: 'Dr Conforme', phone_masked: '+237 6•• •• •• 42', country: 'CM' }] }), { status: 200 }))
        : mockTransport(m, u, i),
    );
    openAdmin('/admin/experts');
    await screen.findByText('Dr Aline Ngono');
    await userEvent.click(screen.getByRole('button', { name: 'Attester un expert' }));
    const dlg = await screen.findByRole('dialog', { name: 'Attester un expert' });
    await userEvent.type(within(dlg).getByLabelText(/Rechercher un compte/), 'dr t');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Chercher' }));
    await within(dlg).findByRole('radio', { name: /Dr Test/ });
    expect(dlg.textContent).not.toContain('+237690000042');
    expect(dlg.textContent).toContain('+237 6•• •• •• 42');
  });

  it('le terme de recherche part dans le corps d un POST, jamais dans l URL', async () => {
    login('u-super');
    const seen: { m: string; u: string; body: unknown }[] = [];
    setTransport((m, u, i) => {
      if (u.includes('/admin/accounts/search')) seen.push({ m, u, body: typeof i.body === 'string' ? JSON.parse(i.body) : null });
      return mockTransport(m, u, i);
    });
    openAdmin('/admin/experts');
    await screen.findByText('Dr Aline Ngono');
    await userEvent.click(screen.getByRole('button', { name: 'Attester un expert' }));
    const dlg = await screen.findByRole('dialog', { name: 'Attester un expert' });
    await userEvent.type(within(dlg).getByLabelText(/Rechercher un compte/), 'essomba');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Chercher' }));
    await within(dlg).findByRole('radio', { name: /Dr Marie Essomba/ });
    expect(seen).toHaveLength(1);
    expect(seen[0].m).toBe('POST');
    expect(seen[0].u).not.toContain('essomba');
    expect(seen[0].u).not.toContain('?');
    expect(seen[0].body).toEqual({ q: 'essomba' });
  });
});
