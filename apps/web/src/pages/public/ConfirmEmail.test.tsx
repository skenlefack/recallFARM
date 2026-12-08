import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setTransport, type Transport } from '../../api/client';
import { newUuid, signupApi } from '../../api/signup';
import { LINK_TOKEN, forgetFragmentToken, takeFragmentToken } from '../../lib/fragmentToken';
import { mockTransport } from '../../mocks/server';
import { resetSignup } from '../../mocks/signup';
import { expectNoSeriousViolations } from '../../test/a11y';
import { renderApp } from '../../test/utils';
import ConfirmEmail from './ConfirmEmail';
import { buildBody } from './Signup';

type Call = { method: string; url: string; headers: Record<string, string>; body: unknown };
const TOKEN = 'A'.repeat(43);

function spy(over?: (c: Call) => Response | null): Call[] {
  const calls: Call[] = [];
  const t: Transport = async (method, url, init) => {
    const c: Call = { method, url, headers: init.headers, body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    return over?.(c) ?? mockTransport(method, url, init);
  };
  setTransport(t);
  return calls;
}

const err = (status: number, code: string, rule: string, extra: object = {}) => new Response(JSON.stringify({ error: { code, message: 'technique', details: { rule, ...extra } } }), { status });
const ok = (body: object) => new Response(JSON.stringify(body), { status: 200 });

/** Inscrit une demande dans le mock et rend son lien (comme le message e-mail). */
async function pendingLink(phone = '+237699123456', email = 'awa@exemple.cm'): Promise<string> {
  setTransport(mockTransport);
  const form = { country: 'CM', phone: '', name: '', email, password: 'une phrase facile', cgu: true, sms: false, whatsapp: false, surveillance: false };
  await signupApi.register(buildBody(newUuid(), form, phone, { cgu: '2026-12', confidentialite: '2026-12' }, 'fr'));
  return (await signupApi.resend(email)).dev_link!;
}

function setHash(token: string) {
  window.history.replaceState(null, '', `/compte/confirmer#t=${token}`);
}

function open(link: string) {
  setHash(link.split('#t=')[1]);
  return renderApp(<ConfirmEmail />, '/compte/confirmer');
}

beforeEach(() => {
  resetSignup();
  forgetFragmentToken();
});
afterEach(() => {
  setTransport(null);
  window.history.replaceState(null, '', '/');
  forgetFragmentToken();
});

describe('/compte/confirmer', () => {
  it('lit le jeton dans #t=, l’efface de la barre d’adresse, confirme une seule fois et annonce le dernier jour inclus', async () => {
    const link = await pendingLink();
    const calls = spy();
    open(link);
    expect(await screen.findByText(/Votre essai gratuit est valable jusqu’au .+ inclus\./)).toBeInTheDocument();
    expect(window.location.hash).toBe('');
    const verifies = calls.filter((c) => c.url.endsWith('/auth/email/verify'));
    expect(verifies).toHaveLength(1);
    expect(verifies[0].body).toEqual({ token: link.split('#t=')[1] });
    expect(verifies[0].headers.Authorization).toBeUndefined();
    expect(Object.keys(verifies[0].headers).map((h) => h.toLowerCase())).not.toContain('x-rf-replay');
    expect(screen.getByRole('heading', { level: 1, name: 'Votre compte est créé' })).toHaveFocus();
  });

  it('aucune session ouverte : bouton vers la connexion, rien dans le navigateur', async () => {
    const link = await pendingLink();
    spy();
    open(link);
    expect(await screen.findByRole('link', { name: 'Me connecter' })).toHaveAttribute('href', '/connexion');
    expect(screen.getByText(/Vous n’êtes pas encore connecté/)).toBeInTheDocument();
    expect(localStorage.length).toBe(0);
  });

  it('essai_deja_utilise : compte en lecture seule, paiement proposé, pas de date', async () => {
    const link = await pendingLink('+237699120000');
    spy();
    open(link);
    expect(await screen.findByText(/Un essai gratuit a déjà été utilisé/)).toBeInTheDocument();
    expect(screen.queryByText(/valable jusqu’au/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Voir les formules' })).toHaveAttribute('href', '/#tarifs');
  });

  it('essai_indisponible : compte en lecture seule', async () => {
    const link = await pendingLink('+237699128888');
    spy();
    open(link);
    expect(await screen.findByText(/L’essai gratuit n’est pas proposé dans votre pays/)).toBeInTheDocument();
  });

  it('lien invalide : message du contrat, connexion et demande d’un nouveau lien', async () => {
    const calls = spy();
    setHash(TOKEN);
    const user = userEvent.setup();
    renderApp(<ConfirmEmail />, '/compte/confirmer');
    expect(await screen.findByText('Ce lien n’est plus valable. Si vous avez déjà confirmé, connectez-vous. Sinon, demandez-en un nouveau.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Me connecter' })).toBeInTheDocument();
    await user.type(screen.getByLabelText('Adresse e-mail de l’inscription'), 'awa@exemple.cm');
    await user.click(screen.getByRole('button', { name: 'Envoyer un nouveau lien' }));
    expect(await screen.findByText(/Si une inscription est en attente/)).toBeInTheDocument();
    expect(calls.find((c) => c.url.endsWith('/email/resend'))!.body).toEqual({ identifier: 'awa@exemple.cm' });
  });

  it('sans jeton (page rechargée, lien tronqué) : demande de rouvrir le lien, aucun appel', async () => {
    const calls = spy();
    renderApp(<ConfirmEmail />, '/compte/confirmer');
    expect(await screen.findByText(/Cette page a besoin du lien complet/)).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it('jeton mal formé dans le fragment : traité comme absent, jamais envoyé', async () => {
    const calls = spy();
    setHash('court');
    renderApp(<ConfirmEmail />, '/compte/confirmer');
    expect(await screen.findByText(/Cette page a besoin du lien complet/)).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it.each([
    ['SIGNUP-PHONE-TAKEN', 'Ce numéro a déjà un compte. Connectez-vous.'],
    ['SIGNUP-EMAIL-TAKEN', 'Cette adresse e-mail a déjà un compte. Connectez-vous.'],
  ])('409 %s : message du contrat et lien vers la connexion', async (rule, text) => {
    spy((c) => (c.url.endsWith('/email/verify') ? err(409, 'CONFLICT', rule) : null));
    setHash(TOKEN);
    renderApp(<ConfirmEmail />, '/compte/confirmer');
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Me connecter' })).toBeInTheDocument();
  });

  it('erreur réseau : « Réessayer » renvoie le même jeton et réussit', async () => {
    const link = await pendingLink();
    let down = true;
    const calls = spy((c) => {
      if (c.url.endsWith('/email/verify') && down) {
        down = false;
        throw new TypeError('offline');
      }
      return null;
    });
    setHash(link.split('#t=')[1]);
    const user = userEvent.setup();
    renderApp(<ConfirmEmail />, '/compte/confirmer');
    expect(await screen.findByText(/Nous n’avons pas pu confirmer votre adresse/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByText(/valable jusqu’au/)).toBeInTheDocument();
    const toks = calls.filter((c) => c.url.endsWith('/email/verify')).map((c) => (c.body as { token: string }).token);
    expect(toks).toHaveLength(2);
    expect(toks[0]).toBe(toks[1]);
  });

  it('429 : message avec attente, « Réessayer » bloqué', async () => {
    spy((c) => (c.url.endsWith('/email/verify') ? err(429, 'RATE_LIMITED', 'AUTH-RATE', { retry_after_s: 120 }) : null));
    setHash(TOKEN);
    renderApp(<ConfirmEmail />, '/compte/confirmer');
    expect(await screen.findByText('Trop de demandes. Réessayez dans 2 min.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeDisabled();
  });

  it('adresse_confirmee (changement d’adresse) : message dédié', async () => {
    spy((c) => (c.url.endsWith('/email/verify') ? ok({ status: 'adresse_confirmee', trial: null, trial_last_day: null }) : null));
    setHash(TOKEN);
    renderApp(<ConfirmEmail />, '/compte/confirmer');
    expect(await screen.findByText('Votre nouvelle adresse e-mail est confirmée.')).toBeInTheDocument();
  });

  it('la date du dernier jour est celle de la réponse, sans décalage de fuseau', async () => {
    spy((c) => (c.url.endsWith('/email/verify') ? ok({ status: 'compte_cree', trial: 'essai_demarre', trial_last_day: '2026-12-31' }) : null));
    setHash(TOKEN);
    renderApp(<ConfirmEmail />, '/compte/confirmer');
    await waitFor(() => expect(screen.getByText(/valable jusqu’au/)).toHaveTextContent(/31 décembre 2026 inclus/));
  });

  it('chargement annoncé ; accessibilité sans violation sérieuse sur l’écran de fin et sur le lien invalide', async () => {
    const link = await pendingLink();
    spy();
    const { container, unmount } = open(link);
    expect(screen.getByText('Confirmation en cours…')).toBeInTheDocument();
    await screen.findByText(/valable jusqu’au/);
    await expectNoSeriousViolations(container);
    unmount();
    forgetFragmentToken();
    setHash(TOKEN);
    const second = renderApp(<ConfirmEmail />, '/compte/confirmer');
    await screen.findByRole('heading', { name: 'Ce lien n’est plus valable' });
    await expectNoSeriousViolations(second.container);
  });

  it('pendant la vérification, le titre est neutre (« Confirmation de votre adresse »), jamais « compte créé »', async () => {
    const link = await pendingLink();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const t: Transport = async (m, u, i) => {
      if (u.endsWith('/email/verify')) await gate;
      return mockTransport(m, u, i);
    };
    setTransport(t);
    open(link);
    expect(screen.getByRole('heading', { level: 1, name: 'Confirmation de votre adresse' })).toBeInTheDocument();
    expect(screen.queryByText('Votre compte est créé')).toBeNull();
    release();
    expect(await screen.findByRole('heading', { level: 1, name: 'Votre compte est créé' })).toBeInTheDocument();
  });

  it('sous StrictMode : un seul POST, et « Réessayer » reste actif après une erreur réseau', async () => {
    const link = await pendingLink();
    let down = true;
    const calls = spy((c) => {
      if (c.url.endsWith('/email/verify') && down) {
        down = false;
        throw new TypeError('offline');
      }
      return null;
    });
    setHash(link.split('#t=')[1]);
    const user = userEvent.setup();
    renderApp(
      <StrictMode>
        <ConfirmEmail />
      </StrictMode>,
      '/compte/confirmer',
    );
    expect(await screen.findByText(/Nous n’avons pas pu confirmer votre adresse/)).toBeInTheDocument();
    expect(calls.filter((c) => c.url.endsWith('/email/verify'))).toHaveLength(1);
    const retry = screen.getByRole('button', { name: 'Réessayer' });
    expect(retry).toBeEnabled();
    await user.click(retry);
    expect(await screen.findByText(/valable jusqu’au/)).toBeInTheDocument();
    expect(calls.filter((c) => c.url.endsWith('/email/verify'))).toHaveLength(2);
  });

  it('un jeton reçu par une autre page (réinitialisation) n’est jamais rendu à la confirmation', () => {
    window.history.replaceState(null, '', `/compte/nouveau-mot-de-passe#t=${TOKEN}`);
    expect(takeFragmentToken()).toBe(TOKEN);
    expect(LINK_TOKEN.test(TOKEN)).toBe(true);
    window.history.replaceState(null, '', '/compte/confirmer');
    expect(takeFragmentToken()).toBeNull();
    window.history.replaceState(null, '', '/compte/nouveau-mot-de-passe');
    expect(takeFragmentToken()).toBe(TOKEN);
  });
});
