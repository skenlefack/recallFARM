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

type Call = { method: string; url: string; headers: Record<string, string>; body: { token?: string; action?: string; password?: string } & Record<string, unknown> };
const TOKEN = 'A'.repeat(43);
const PW = 'une phrase facile';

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
const verifies = (calls: Call[], action?: string) => calls.filter((c) => c.url.endsWith('/auth/email/verify') && (!action || c.body.action === action));

const err = (status: number, code: string, rule: string, extra: object = {}) => new Response(JSON.stringify({ error: { code, message: 'technique', details: { rule, ...extra } } }), { status });
const ok = (body: object) => new Response(JSON.stringify(body), { status: 200 });
const preview = (over: object = {}) => ok({ purpose: 'inscription', phone_masked: '+237 ••• ••• •56', name_initial: 'A', requested_at: '2026-12-08T10:15:00.000Z', ...over });

/** Inscrit une demande dans le mock et rend son lien (comme le message e-mail). */
async function pendingLink(phone = '+237699123456', email = 'awa@exemple.cm'): Promise<string> {
  setTransport(mockTransport);
  const form = { country: 'CM', phone: '', name: 'Awa', email, password: PW, cgu: true, sms: false, whatsapp: false, surveillance: false };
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

async function confirmWith(user: ReturnType<typeof userEvent.setup>, pw = PW) {
  await user.type(await screen.findByLabelText('Mot de passe choisi à l’inscription'), pw);
  await user.click(screen.getByRole('button', { name: 'Oui, créer mon compte' }));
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

describe('/compte/confirmer : aperçu, confirmation explicite', () => {
  it('au chargement : aperçu seulement (numéro masqué, heure), aucune confirmation sans clic ; le jeton quitte la barre d’adresse', async () => {
    const link = await pendingLink();
    const calls = spy();
    open(link);
    expect(await screen.findByText(/Créer le compte du numéro \+237 ••• ••• •56 \(demande du .+\) \?/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Confirmer votre inscription' })).toHaveFocus();
    expect(window.location.hash).toBe('');
    expect(verifies(calls).map((c) => c.body.action)).toEqual(['apercu']);
    expect(verifies(calls)[0].body).toEqual({ token: link.split('#t=')[1], action: 'apercu' });
    expect(screen.getByRole('button', { name: 'Oui, créer mon compte' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Ce n’est pas moi' })).toBeEnabled();
    // laisse le temps à un envoi automatique éventuel
    await new Promise((r) => setTimeout(r, 50));
    expect(verifies(calls)).toHaveLength(1);
  });

  it('« Oui, créer mon compte » avec le mot de passe choisi : confirmer, dernier jour inclus, aucune session, aucun en-tête de relecture', async () => {
    const link = await pendingLink();
    const calls = spy();
    const user = userEvent.setup();
    open(link);
    await confirmWith(user);
    expect(await screen.findByText(/Votre essai gratuit est valable jusqu’au .+ inclus\./)).toBeInTheDocument();
    const c = verifies(calls, 'confirmer');
    expect(c).toHaveLength(1);
    expect(c[0].body).toEqual({ token: link.split('#t=')[1], action: 'confirmer', password: PW });
    expect(c[0].headers.Authorization).toBeUndefined();
    expect(Object.keys(c[0].headers).map((h) => h.toLowerCase())).not.toContain('x-rf-replay');
    expect(screen.getByRole('heading', { level: 1, name: 'Votre compte est créé' })).toHaveFocus();
    expect(screen.getByRole('link', { name: 'Me connecter' })).toHaveAttribute('href', '/connexion');
    expect(screen.getByText(/Vous n’êtes pas encore connecté/)).toBeInTheDocument();
    expect(localStorage.length).toBe(0);
  });

  it('mot de passe faux : 403 AUTH-SIGNUP-PASSWORD, le lien n’est pas consommé, essais restants annoncés, on peut réessayer', async () => {
    const link = await pendingLink();
    spy();
    const user = userEvent.setup();
    open(link);
    await confirmWith(user, 'mauvais mot de passe');
    expect(await screen.findByText(/Ce n’est pas le mot de passe choisi à l’inscription\. Il reste 4 essai/)).toBeInTheDocument();
    const field = screen.getByLabelText('Mot de passe choisi à l’inscription');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    await user.clear(field);
    await user.type(field, PW);
    await user.click(screen.getByRole('button', { name: 'Oui, créer mon compte' }));
    expect(await screen.findByText(/valable jusqu’au/)).toBeInTheDocument();
  });

  it('cinquième échec : lien révoqué, message « Ce lien n’est plus valable »', async () => {
    const link = await pendingLink();
    spy();
    const user = userEvent.setup();
    open(link);
    const field = await screen.findByLabelText('Mot de passe choisi à l’inscription');
    for (let i = 0; i < 5; i++) {
      await user.clear(field).catch(() => undefined);
      await user.type(field, 'mauvais mot de passe');
      await user.click(screen.getByRole('button', { name: 'Oui, créer mon compte' }));
      if (i < 4) await screen.findByText(/Il reste/);
    }
    expect(await screen.findByRole('heading', { name: 'Ce lien n’est plus valable' })).toBeInTheDocument();
  });

  it('champ vide : message local, rien n’est envoyé', async () => {
    const link = await pendingLink();
    const calls = spy();
    const user = userEvent.setup();
    open(link);
    await user.click(await screen.findByRole('button', { name: 'Oui, créer mon compte' }));
    expect(await screen.findByText('Saisissez le mot de passe choisi à l’inscription.')).toBeInTheDocument();
    expect(verifies(calls, 'confirmer')).toHaveLength(0);
  });

  it('« Ce n’est pas moi » : action refuser, « C’est noté, rien n’a été créé. », pas de compte', async () => {
    const link = await pendingLink();
    const calls = spy();
    const user = userEvent.setup();
    open(link);
    await user.click(await screen.findByRole('button', { name: 'Ce n’est pas moi' }));
    expect(await screen.findByText('C’est noté, rien n’a été créé.')).toBeInTheDocument();
    expect(verifies(calls, 'refuser')).toHaveLength(1);
    expect(verifies(calls, 'refuser')[0].body).toEqual({ token: link.split('#t=')[1], action: 'refuser' });
    expect(verifies(calls, 'confirmer')).toHaveLength(0);
    // le lien est consommé
    await expect(signupApi.previewLink(link.split('#t=')[1])).rejects.toMatchObject({ details: { rule: 'AUTH-LINK-INVALID' } });
  });

  it('essai_deja_utilise : compte en lecture seule, paiement proposé, pas de date', async () => {
    const link = await pendingLink('+237699120000');
    spy();
    const user = userEvent.setup();
    open(link);
    await confirmWith(user);
    expect(await screen.findByText(/Un essai gratuit a déjà été utilisé/)).toBeInTheDocument();
    expect(screen.queryByText(/valable jusqu’au/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Voir les formules' })).toHaveAttribute('href', '/#tarifs');
  });

  it('essai_indisponible : compte en lecture seule', async () => {
    const link = await pendingLink('+237699128888');
    spy();
    const user = userEvent.setup();
    open(link);
    await confirmWith(user);
    expect(await screen.findByText(/L’essai gratuit n’est pas proposé dans votre pays/)).toBeInTheDocument();
  });

  it('lien invalide dès l’aperçu : message du contrat, connexion et demande d’un nouveau lien', async () => {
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
  ])('409 %s au clic : message du contrat et lien vers la connexion', async (rule, text) => {
    spy((c) => (c.body.action === 'apercu' ? preview() : c.url.endsWith('/email/verify') ? err(409, 'CONFLICT', rule) : null));
    setHash(TOKEN);
    const user = userEvent.setup();
    renderApp(<ConfirmEmail />, '/compte/confirmer');
    await confirmWith(user);
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Me connecter' })).toBeInTheDocument();
  });

  it('erreur réseau à l’aperçu : « Réessayer » rejoue l’aperçu avec le même jeton', async () => {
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
    expect(await screen.findByRole('button', { name: 'Oui, créer mon compte' })).toBeInTheDocument();
    const toks = verifies(calls).map((c) => c.body.token);
    expect(toks).toHaveLength(2);
    expect(toks[0]).toBe(toks[1]);
  });

  it('erreur réseau au clic : le formulaire reste, un second clic réussit avec le même jeton', async () => {
    const link = await pendingLink();
    let down = true;
    const calls = spy((c) => {
      if (c.body.action === 'confirmer' && down) {
        down = false;
        throw new TypeError('offline');
      }
      return null;
    });
    setHash(link.split('#t=')[1]);
    const user = userEvent.setup();
    renderApp(<ConfirmEmail />, '/compte/confirmer');
    await confirmWith(user);
    expect(await screen.findByText(/Nous n’avons pas pu confirmer votre adresse/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Oui, créer mon compte' }));
    expect(await screen.findByText(/valable jusqu’au/)).toBeInTheDocument();
    const toks = verifies(calls, 'confirmer').map((c) => c.body.token);
    expect(toks).toHaveLength(2);
    expect(toks[0]).toBe(toks[1]);
  });

  it('429 à l’aperçu : message avec attente, « Réessayer » bloqué', async () => {
    spy((c) => (c.url.endsWith('/email/verify') ? err(429, 'RATE_LIMITED', 'AUTH-RATE', { retry_after_s: 120 }) : null));
    setHash(TOKEN);
    renderApp(<ConfirmEmail />, '/compte/confirmer');
    expect(await screen.findByText('Trop de demandes. Réessayez dans 2 min.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeDisabled();
  });

  it('adresse_confirmee (changement d’adresse) : aperçu « changement_adresse », mot de passe du compte, message dédié', async () => {
    spy((c) => (c.body.action === 'apercu' ? preview({ purpose: 'changement_adresse' }) : c.url.endsWith('/email/verify') ? ok({ status: 'adresse_confirmee', trial: null, trial_last_day: null }) : null));
    setHash(TOKEN);
    const user = userEvent.setup();
    renderApp(<ConfirmEmail />, '/compte/confirmer');
    expect(await screen.findByRole('heading', { name: 'Confirmer votre nouvelle adresse' })).toBeInTheDocument();
    expect(screen.getByRole('form', { name: 'Confirmer votre nouvelle adresse' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Oui, confirmer cette adresse' }));
    expect(await screen.findByText('Saisissez le mot de passe de votre compte.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Mot de passe de votre compte'), PW);
    await user.click(screen.getByRole('button', { name: 'Oui, confirmer cette adresse' }));
    expect(await screen.findByText('Votre nouvelle adresse e-mail est confirmée.')).toBeInTheDocument();
  });

  it('429 au clic : le message suit le décompte vivant, puis « dans un instant »', async () => {
    spy((c) => (c.body.action === 'apercu' ? preview() : c.url.endsWith('/email/verify') ? err(429, 'RATE_LIMITED', 'AUTH-RATE', { retry_after_s: 2 }) : null));
    setHash(TOKEN);
    const user = userEvent.setup();
    renderApp(<ConfirmEmail />, '/compte/confirmer');
    await confirmWith(user);
    expect(await screen.findByText('Trop de demandes. Réessayez dans 2 s.')).toBeInTheDocument();
    expect(await screen.findByText('Trop de demandes. Réessayez dans 1 s.', undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(await screen.findByText('Trop de demandes. Réessayez dans un instant.', undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Oui, créer mon compte' })).toBeEnabled();
  });

  it('la date du dernier jour est celle de la réponse, sans décalage de fuseau', async () => {
    spy((c) => (c.body.action === 'apercu' ? preview() : c.url.endsWith('/email/verify') ? ok({ status: 'compte_cree', trial: 'essai_demarre', trial_last_day: '2026-12-31' }) : null));
    setHash(TOKEN);
    const user = userEvent.setup();
    renderApp(<ConfirmEmail />, '/compte/confirmer');
    await confirmWith(user);
    await waitFor(() => expect(screen.getByText(/valable jusqu’au/)).toHaveTextContent(/31 décembre 2026 inclus/));
  });

  it('pendant l’aperçu, le titre est neutre (« Confirmation de votre adresse »), jamais « compte créé »', async () => {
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
    expect(await screen.findByRole('heading', { level: 1, name: 'Confirmer votre inscription' })).toBeInTheDocument();
  });

  it('sous StrictMode : un seul aperçu', async () => {
    const link = await pendingLink();
    const calls = spy();
    setHash(link.split('#t=')[1]);
    renderApp(
      <StrictMode>
        <ConfirmEmail />
      </StrictMode>,
      '/compte/confirmer',
    );
    await screen.findByRole('button', { name: 'Oui, créer mon compte' });
    expect(verifies(calls)).toHaveLength(1);
  });

  it('sous StrictMode : « Réessayer » reste actif après une erreur réseau à l’aperçu, et le même jeton est rejoué', async () => {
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
    expect(verifies(calls)).toHaveLength(1);
    const retry = screen.getByRole('button', { name: 'Réessayer' });
    expect(retry).toBeEnabled();
    await user.click(retry);
    expect(await screen.findByRole('button', { name: 'Oui, créer mon compte' })).toBeInTheDocument();
    const toks = verifies(calls).map((c) => c.body.token);
    expect(toks).toHaveLength(2);
    expect(toks[0]).toBe(toks[1]);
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

  it('accessibilité : aperçu, fin de confirmation et lien invalide sans violation sérieuse', async () => {
    const link = await pendingLink();
    spy();
    const user = userEvent.setup();
    const { container, unmount } = open(link);
    await screen.findByRole('button', { name: 'Oui, créer mon compte' });
    await expectNoSeriousViolations(container);
    await confirmWith(user);
    await screen.findByText(/valable jusqu’au/);
    await expectNoSeriousViolations(container);
    unmount();
    forgetFragmentToken();
    setHash(TOKEN);
    const second = renderApp(<ConfirmEmail />, '/compte/confirmer');
    await screen.findByRole('heading', { name: 'Ce lien n’est plus valable' });
    await expectNoSeriousViolations(second.container);
  });
});
