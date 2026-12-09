import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { setTransport, type Transport } from '../api/client';
import { setLocale } from '../lib/i18n';
import { clearResetOrigin, rememberResetOrigin } from '../lib/resetOrigin';
import { forgetFragmentToken, takeFragmentToken } from '../lib/fragmentToken';
import { parseIdentifier } from '../lib/identifier';
import { checkPasswordLength } from '../lib/passwordPolicy';
import { mockTransport } from '../mocks/server';
import ResetPassword from '../pages/public/ResetPassword';
import { renderApp } from '../test/utils';
import { advance, apiError, json } from './authTestkit';
import ForgotPassword from './pages/ForgotPassword';

const TOKEN = 'A'.repeat(20) + 'b_-' + '0'.repeat(20);
const PATH = '/compte/nouveau-mot-de-passe';

type Call = { method: string; url: string; body: Record<string, unknown> };

/** Transport espion : note les appels, repond avec `answer` pour l'URL visee. */
function spy(url: string, answer: (n: number) => Response) {
  const calls: Call[] = [];
  const tr: Transport = (m, u, i) => {
    if (m === 'POST' && u === url) {
      calls.push({ method: m, url: u, body: JSON.parse(String(i.body)) as Record<string, unknown> });
      return Promise.resolve(answer(calls.length));
    }
    return mockTransport(m, u, i);
  };
  setTransport(tr);
  return calls;
}

beforeEach(() => {
  forgetFragmentToken();
  rememberResetOrigin('admin'); // la demande vient de la console (ForgotPassword admin)
});
afterEach(() => clearResetOrigin());
afterEach(() => {
  setTransport(null);
  setLocale('fr');
  vi.useRealTimers();
  forgetFragmentToken();
  window.history.replaceState(null, '', '/');
});

describe('identifiant et politique (aides de saisie)', () => {
  it.each([
    ['+237 6 90 00 00 02', { kind: 'phone', value: '+237690000002' }],
    ['00 33 6 12 34 56 78', { kind: 'phone', value: '+33612345678' }],
    [' Aicha@Exemple.ORG ', { kind: 'email', value: 'aicha@exemple.org' }],
    ['690000002', null],
    ['', null],
    ['a@b', null],
    ['+0123456789', null],
    ['+12', null],
  ])('parseIdentifier(%j)', (raw, expected) => {
    expect(parseIdentifier(raw)).toEqual(expected);
  });
  it('longueur : 8 a 128 caracteres, comptes en points de code', () => {
    expect(checkPasswordLength('1234567')).toBe('too_short');
    expect(checkPasswordLength('12345678')).toBeNull();
    expect(checkPasswordLength('a'.repeat(128))).toBeNull();
    expect(checkPasswordLength('a'.repeat(129))).toBe('too_long');
    expect(checkPasswordLength('😀'.repeat(8))).toBeNull();
  });
});

describe('jeton du fragment', () => {
  it('lit #t=, efface la barre d adresse, garde le jeton en memoire (relecture identique)', () => {
    window.history.replaceState(null, '', `${PATH}?x=1#t=${TOKEN}`);
    expect(takeFragmentToken()).toBe(TOKEN);
    expect(window.location.hash).toBe('');
    expect(window.location.search).toBe('?x=1');
    expect(takeFragmentToken()).toBe(TOKEN);
  });
  it('jamais depuis la query ; forme invalide refusee', () => {
    window.history.replaceState(null, '', `${PATH}?t=${TOKEN}`);
    expect(takeFragmentToken()).toBeNull();
    window.history.replaceState(null, '', `${PATH}#t=court`);
    expect(takeFragmentToken()).toBeNull();
    expect(window.location.hash).toBe('');
  });
});

describe('mot de passe oublie', () => {
  function renderForgot() {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderApp(
      <Routes>
        <Route path="/admin/mot-de-passe-oublie" element={<ForgotPassword />} />
      </Routes>,
      '/admin/mot-de-passe-oublie',
    );
    return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  }
  const send = async (user: ReturnType<typeof userEvent.setup>, id: string) => {
    await user.type(screen.getByLabelText('Téléphone ou e-mail'), id);
    await user.click(screen.getByRole('button', { name: 'Envoyer le lien' }));
  };

  it('202 : message neutre identique, identifiant normalise envoye, attente avant un nouvel envoi', async () => {
    const calls = spy('/v1/auth/password/forgot', () => json(202, { sent: true, retry_after_s: 30 }));
    const user = renderForgot();
    await send(user, ' Aicha@Exemple.org');
    const msg = await screen.findByText(/Si un compte correspond et qu’il a une adresse e-mail, un lien vient d’y être envoyé/);
    expect(msg).toHaveAttribute('role', 'status');
    expect(calls[0].body).toEqual({ identifier: 'aicha@exemple.org' });
    expect(screen.getByRole('button', { name: 'Envoyer le lien (dans 30 s)' })).toBeDisabled();
    await advance(31_000);
    expect(await screen.findByRole('button', { name: 'Envoyer le lien' })).toBeEnabled();
  });

  it('meme message pour un numero ; pas de lien affiche sans dev_link', async () => {
    spy('/v1/auth/password/forgot', () => json(202, { sent: true, retry_after_s: 30 }));
    const user = renderForgot();
    await send(user, '+237690000002');
    expect(await screen.findByText(/Si un compte correspond/)).toBeInTheDocument();
    expect(screen.queryByText(/Mode développement/)).toBeNull();
  });

  it('identifiant invalide : alerte reliee au champ, rien n est envoye', async () => {
    const calls = spy('/v1/auth/password/forgot', () => json(202, { sent: true, retry_after_s: 30 }));
    const user = renderForgot();
    await send(user, '690000002');
    expect(await screen.findByRole('alert')).toHaveTextContent('indicatif du pays');
    expect(screen.getByLabelText('Téléphone ou e-mail')).toHaveAccessibleDescription(/indicatif du pays/);
    expect(calls).toHaveLength(0);
  });

  it('429 : attente indiquee, bouton desactive', async () => {
    spy('/v1/auth/password/forgot', () => apiError(429, 'RATE_LIMITED', 'AUTH-RATE', { retry_after_s: 600 }));
    const user = renderForgot();
    await send(user, 'a@b.cm');
    expect(await screen.findByRole('alert')).toHaveTextContent('Trop de demandes. Réessayez dans 10 min.');
    expect(screen.getByRole('button', { name: 'Envoyer le lien (dans 10 min)' })).toBeDisabled();
  });

  it('erreur serveur : message generique', async () => {
    spy('/v1/auth/password/forgot', () => json(500, { error: { code: 'SERVER_ERROR', message: 'x' } }));
    const user = renderForgot();
    await send(user, 'a@b.cm');
    expect(await screen.findByRole('alert')).toHaveTextContent('Envoi impossible pour le moment.');
  });

  it('mock : le lien de demonstration (dev_link) est affiche hors production', async () => {
    setTransport(mockTransport);
    const user = renderForgot();
    await send(user, 'a@b.cm');
    expect(await screen.findByText(/Mode développement : lien/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /#t=/ })).toHaveAttribute('href', expect.stringContaining('/compte/nouveau-mot-de-passe#t='));
  });
});

describe('page de reinitialisation', () => {
  function renderReset(hash: string | null = `#t=${TOKEN}`, search = '') {
    window.history.replaceState(null, '', `${PATH}${search}${hash ?? ''}`);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderApp(
      <Routes>
        <Route path={PATH} element={<ResetPassword />} />
        <Route path="/admin/login" element={<p>Connexion atteinte</p>} />
        <Route path="/admin/mot-de-passe-oublie" element={<p>Ecran oubli</p>} />
      </Routes>,
      PATH,
    );
    return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  }
  const submit = async (user: ReturnType<typeof userEvent.setup>, pw: string, again = pw) => {
    await user.type(screen.getByLabelText('Nouveau mot de passe'), pw);
    await user.type(screen.getByLabelText('Confirmer le mot de passe'), again);
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
  };

  it('lit le jeton dans le fragment, l efface de l adresse des l affichage, aide sur la politique, autocomplete new-password', () => {
    spy('/v1/auth/password/reset', () => json(200, { status: 'mot_de_passe_change' }));
    renderReset();
    expect(window.location.hash).toBe('');
    expect(window.location.href).not.toContain(TOKEN);
    const field = screen.getByLabelText('Nouveau mot de passe');
    expect(field).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByLabelText('Confirmer le mot de passe')).toHaveAttribute('autocomplete', 'new-password');
    expect(field).toHaveAccessibleDescription(/Au moins 8 caractères/);
    expect(field).toHaveFocus();
  });

  it('succes : jeton poste dans le corps (jamais en query), redirection vers la connexion avec le message', async () => {
    const calls = spy('/v1/auth/password/reset', () => json(200, { status: 'mot_de_passe_change' }));
    const user = renderReset();
    await submit(user, 'une phrase facile à retenir');
    expect(await screen.findByText('Connexion atteinte')).toBeInTheDocument();
    expect(calls).toEqual([{ method: 'POST', url: '/v1/auth/password/reset', body: { token: TOKEN, password: 'une phrase facile à retenir' } }]);
    expect(calls[0].url).not.toContain(TOKEN);
    expect(takeFragmentToken()).toBeNull();
  });

  it('jeton en query (pas en fragment) : refuse sans appeler l API, propose « Mot de passe oublie »', async () => {
    const calls = spy('/v1/auth/password/reset', () => json(200, { status: 'mot_de_passe_change' }));
    renderReset(null, `?t=${TOKEN}`);
    expect(screen.getByRole('heading', { name: 'Ouvrez le lien reçu' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Mot de passe oublié' })).toHaveAttribute('href', '/admin/mot-de-passe-oublie');
    expect(calls).toHaveLength(0);
  });

  it('sans jeton ou jeton mal forme : meme ecran', () => {
    renderReset('#t=court');
    expect(screen.getByRole('alert')).toHaveTextContent('Rouvrez-le depuis votre messagerie');
  });

  it('trop court : refuse sur place, rien n est envoye', async () => {
    const calls = spy('/v1/auth/password/reset', () => json(200, { status: 'mot_de_passe_change' }));
    const user = renderReset();
    await submit(user, '1234567');
    expect(await screen.findByRole('alert')).toHaveTextContent('Trop court : au moins 8 caractères.');
    expect(screen.getByLabelText('Nouveau mot de passe')).toHaveAttribute('aria-invalid', 'true');
    expect(calls).toHaveLength(0);
  });

  it('champs limites a 128 caracteres (rien n est tronque en silence au-dela : le serveur garde le dernier mot)', () => {
    renderReset();
    expect(screen.getByLabelText('Nouveau mot de passe')).toHaveAttribute('maxlength', '128');
    expect(screen.getByLabelText('Confirmer le mot de passe')).toHaveAttribute('maxlength', '128');
  });

  it('confirmation differente : refuse sur place', async () => {
    const calls = spy('/v1/auth/password/reset', () => json(200, { status: 'mot_de_passe_change' }));
    const user = renderReset();
    await submit(user, 'un-bon-mot-de-passe', 'un-autre-mot-de-passe');
    expect(await screen.findByRole('alert')).toHaveTextContent('Les deux mots de passe ne sont pas identiques.');
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['too_common', 'Ce mot de passe est trop courant.'],
    ['contains_identifier', 'Ne reprenez pas votre numéro ou votre e-mail'],
    ['too_short', 'Trop court'],
    ['too_long', 'Trop long'],
    ['autre_raison', 'n’est pas accepté'],
  ])('AUTH-PASSWORD-POLICY (%s) : message precis, le lien reste utilisable, focus sur le champ', async (reason, text) => {
    const calls = spy('/v1/auth/password/reset', () => apiError(422, 'VALIDATION_ERROR', 'AUTH-PASSWORD-POLICY', { reason }));
    const user = renderReset();
    await submit(user, 'motdepasse1');
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(calls).toHaveLength(1);
    expect(screen.getByLabelText('Nouveau mot de passe')).toBeVisible();
    await waitFor(() => expect(screen.getByLabelText('Nouveau mot de passe')).toHaveFocus());
  });

  it('AUTH-LINK-INVALID : ecran lien expire avec « Mot de passe oublie »', async () => {
    spy('/v1/auth/password/reset', () => apiError(422, 'BUSINESS_RULE', 'AUTH-LINK-INVALID'));
    const user = renderReset();
    await submit(user, 'un-bon-mot-de-passe');
    expect(await screen.findByRole('heading', { name: 'Ce lien n’est plus valable' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Mot de passe oublié' })).toBeInTheDocument();
  });

  it('429 : attente, bouton desactive, le texte du serveur n est pas montre', async () => {
    spy('/v1/auth/password/reset', () => apiError(429, 'RATE_LIMITED', 'AUTH-RATE', { retry_after_s: 45 }));
    const user = renderReset();
    await submit(user, 'un-bon-mot-de-passe');
    expect(await screen.findByRole('alert')).toHaveTextContent('Trop d’essais. Réessayez dans 45 s.');
    expect(screen.getByRole('button', { name: 'Enregistrer le mot de passe (45 s)' })).toBeDisabled();
  });

  it('erreur serveur : message generique, le lien reste valable', async () => {
    spy('/v1/auth/password/reset', () => json(500, { error: { code: 'SERVER_ERROR', message: 'x' } }));
    const user = renderReset();
    await submit(user, 'un-bon-mot-de-passe');
    expect(await screen.findByRole('alert')).toHaveTextContent('votre lien reste valable');
  });

  it('afficher / masquer agit sur les deux champs', async () => {
    const user = renderReset();
    await user.click(screen.getByRole('button', { name: 'Afficher les mots de passe' }));
    expect(screen.getByLabelText('Nouveau mot de passe')).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('Confirmer le mot de passe')).toHaveAttribute('type', 'text');
  });

  it('mock de bout en bout : lien emis par « oublie », reset, puis le meme lien est refuse', async () => {
    setTransport(mockTransport);
    const f: { dev_link: string } = (await (await mockTransport('POST', '/v1/auth/password/forgot', { headers: {}, body: JSON.stringify({ identifier: 'a@b.cm' }) })).json()) as { dev_link: string };
    const t = f.dev_link.split('#t=')[1];
    const call = (token: string, password: string) => mockTransport('POST', '/v1/auth/password/reset', { headers: {}, body: JSON.stringify({ token, password }) });
    expect((await call(t, 'court')).status).toBe(422);
    expect((await call(t, 'motdepasse')).status).toBe(422);
    expect((await call(t, 'une phrase facile')).status).toBe(200);
    expect((await call(t, 'une phrase facile')).status).toBe(422);
  });

  it('en anglais', () => {
    setLocale('en');
    renderReset();
    expect(screen.getByRole('heading', { name: 'Choose a password' })).toBeInTheDocument();
    expect(screen.getByLabelText('New password')).toBeInTheDocument();
  });
});
