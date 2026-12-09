import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router';
import { setTransport, type Transport } from '../api/client';
import { session } from '../api/session';
import { devLinkHref } from '../lib/devLink';
import { captureLinkTokenAtBoot, forgetFragmentToken, RESET_PATH } from '../lib/fragmentToken';
import { setLocale } from '../lib/i18n';
import { rememberResetOrigin } from '../lib/resetOrigin';
import { mockTransport } from '../mocks/server';
import ResetPassword from '../pages/public/ResetPassword';
import { renderApp } from '../test/utils';
import { advance, apiError, json } from './authTestkit';
import Login from './pages/Login';

const TOKEN = 'B'.repeat(43);

function spy(url: string, answer: (n: number) => Response) {
  let n = 0;
  const tr: Transport = (m, u, i) => (m === 'POST' && u === url ? Promise.resolve(answer(++n)) : mockTransport(m, u, i));
  setTransport(tr);
}

beforeEach(() => forgetFragmentToken());
afterEach(() => {
  setTransport(null);
  session.clear();
  setLocale('fr');
  vi.useRealTimers();
  forgetFragmentToken();
  window.history.replaceState(null, '', '/');
});

describe('M1 : une reinitialisation reussie vide la session locale', () => {
  it('session ouverte -> reinitialisation -> ecran de connexion avec le message, session vide', async () => {
    rememberResetOrigin('admin');
    spy('/v1/auth/password/reset', () => json(200, { status: 'mot_de_passe_change' }));
    session.setTokens('mock-at.u-aicha.1', 'mock-rt.u-aicha.1', 'login');
    window.history.replaceState(null, '', `${RESET_PATH}#t=${TOKEN}`);
    renderApp(
      <Routes>
        <Route path={RESET_PATH} element={<ResetPassword />} />
        <Route path="/admin/login" element={<Login />} />
        <Route path="/admin" element={<p>Tableau atteint</p>} />
      </Routes>,
      RESET_PATH,
    );
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Nouveau mot de passe'), 'une phrase facile');
    await user.type(screen.getByLabelText('Confirmer le mot de passe'), 'une phrase facile');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    expect(await screen.findByText('Votre mot de passe est enregistré. Connectez-vous avec.')).toBeInTheDocument();
    expect(screen.queryByText('Tableau atteint')).toBeNull();
    expect(session.isAuthenticated).toBe(false);
    expect(screen.queryByText(/session a expiré/)).toBeNull();
  });
});

describe('M2 : le routeur ne voit jamais le jeton', () => {
  function Probe() {
    const l = useLocation();
    return <output data-testid="loc">{JSON.stringify({ hash: l.hash, search: l.search })}</output>;
  }
  it('BrowserRouter reel : fragment capte avant le rendu, useLocation().hash vide, adresse sans jeton, jeton utilisable', async () => {
    window.history.replaceState(null, '', `${RESET_PATH}#t=${TOKEN}`);
    captureLinkTokenAtBoot(); // main.tsx, avant createRoot
    expect(window.location.href).not.toContain(TOKEN);
    expect(window.location.hash).toBe('');
    const sent: string[] = [];
    setTransport((m, u, i) => {
      if (u === '/v1/auth/password/reset') {
        sent.push(String(i.body));
        return Promise.resolve(apiError(422, 'VALIDATION_ERROR', 'AUTH-PASSWORD-POLICY', { reason: 'too_common' }));
      }
      return mockTransport(m, u, i);
    });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>
        <BrowserRouter>
          <Probe />
          <Routes>
            <Route path={RESET_PATH} element={<ResetPassword />} />
          </Routes>
        </BrowserRouter>
      </QueryClientProvider>,
    );
    expect(JSON.parse(screen.getByTestId('loc').textContent ?? '{}')).toEqual({ hash: '', search: '' });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Nouveau mot de passe'), 'motdepasse1');
    await user.type(screen.getByLabelText('Confirmer le mot de passe'), 'motdepasse1');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    await screen.findByRole('alert');
    expect(JSON.parse(sent[0])).toEqual({ token: TOKEN, password: 'motdepasse1' });
    expect(window.location.href).not.toContain(TOKEN);
  });

  it('ailleurs que sur la page de reinitialisation, rien n est capte ni efface', () => {
    window.history.replaceState(null, '', `/autre#t=${TOKEN}`);
    captureLinkTokenAtBoot();
    expect(window.location.hash).toBe(`#t=${TOKEN}`);
  });
});

describe('connexion : attente', () => {
  const login = (answer: (n: number) => Response) => spy('/v1/auth/login', answer);
  function renderLogin() {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderApp(
      <Routes>
        <Route path="/admin/login" element={<Login />} />
      </Routes>,
      '/admin/login',
    );
    return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  }
  const go = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.type(screen.getByLabelText('Téléphone ou e-mail'), '+33612345678');
    await user.type(screen.getByLabelText('Mot de passe'), 'x');
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
  };

  it('mineur 1 : le message 429 disparait avec l attente (jamais de message sans blocage)', async () => {
    login(() => apiError(429, 'RATE_LIMITED', 'AUTH-RATE', { retry_after_s: 2 }));
    const user = renderLogin();
    await go(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('Trop d’essais');
    await advance(3000);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.getByRole('button', { name: 'Se connecter' })).toBeEnabled();
  });

  it('mineur 2 : AUTH-RATE repart a zero quand on change d identifiant ; AUTH-BUSY non', async () => {
    login((n) => apiError(429, 'RATE_LIMITED', n === 1 ? 'AUTH-RATE' : 'AUTH-BUSY', { retry_after_s: 300 }));
    const user = renderLogin();
    await go(user);
    expect(await screen.findByRole('button', { name: 'Se connecter (dans 5 min)' })).toBeDisabled();
    await user.type(screen.getByLabelText('Téléphone ou e-mail'), '9');
    expect(await screen.findByRole('button', { name: 'Se connecter' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByRole('button', { name: 'Se connecter (dans 5 min)' })).toBeDisabled();
    await user.type(screen.getByLabelText('Téléphone ou e-mail'), '0');
    expect(screen.getByRole('button', { name: 'Se connecter (dans 5 min)' })).toBeDisabled();
  });

  it('mineur 3 : aucun indicatif de pays dans les textes et le champ du parcours', () => {
    login(() => json(200, {}));
    renderLogin();
    expect(screen.getByLabelText('Téléphone ou e-mail')).not.toHaveAttribute('placeholder', expect.stringContaining('237'));
    expect(document.body.textContent).not.toContain('237');
  });

  it('mineur 7 : champ limite a 128, 422 avec un message propre', async () => {
    login(() => apiError(422, 'VALIDATION_ERROR', 'FORM'));
    const user = renderLogin();
    expect(screen.getByLabelText('Mot de passe')).toHaveAttribute('maxlength', '128');
    await go(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('Vérifiez l’identifiant et le mot de passe saisis.');
  });
});

describe('page de reinitialisation : details', () => {
  function renderReset() {
    window.history.replaceState(null, '', `${RESET_PATH}#t=${TOKEN}`);
    renderApp(
      <Routes>
        <Route path={RESET_PATH} element={<ResetPassword />} />
      </Routes>,
      RESET_PATH,
    );
    return userEvent.setup();
  }
  it('mineur 5 : confirmation differente -> erreur et focus sur le champ de confirmation', async () => {
    const user = renderReset();
    await user.type(screen.getByLabelText('Nouveau mot de passe'), 'un-bon-mot-de-passe');
    await user.type(screen.getByLabelText('Confirmer le mot de passe'), 'un-autre-mot-de-passe');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    const again = screen.getByLabelText('Confirmer le mot de passe');
    await waitFor(() => expect(again).toHaveFocus());
    expect(again).toHaveAttribute('aria-invalid', 'true');
    expect(again).toHaveAccessibleDescription(/pas identiques/);
    expect(screen.getByLabelText('Nouveau mot de passe')).toHaveAttribute('aria-invalid', 'false');
  });
  it('mineur 5 : trop court -> erreur et focus sur le nouveau mot de passe', async () => {
    const user = renderReset();
    await user.type(screen.getByLabelText('Nouveau mot de passe'), '123');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    const pw = screen.getByLabelText('Nouveau mot de passe');
    expect(pw).toHaveFocus();
    expect(pw).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Confirmer le mot de passe')).toHaveAttribute('aria-invalid', 'false');
  });
  it('mineur 7 : VALIDATION_ERROR hors politique -> message propre', async () => {
    spy('/v1/auth/password/reset', () => apiError(422, 'VALIDATION_ERROR', 'FORM'));
    const user = renderReset();
    await user.type(screen.getByLabelText('Nouveau mot de passe'), 'un-bon-mot-de-passe');
    await user.type(screen.getByLabelText('Confirmer le mot de passe'), 'un-bon-mot-de-passe');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Vérifiez le mot de passe saisi.');
  });
  it('mineur 1 et 6 : 429 sur la page, libelle par cle, message efface a la fin de l attente', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    spy('/v1/auth/password/reset', () => apiError(429, 'RATE_LIMITED', 'AUTH-RATE', { retry_after_s: 2 }));
    window.history.replaceState(null, '', `${RESET_PATH}#t=${TOKEN}`);
    renderApp(
      <Routes>
        <Route path={RESET_PATH} element={<ResetPassword />} />
      </Routes>,
      RESET_PATH,
    );
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.type(screen.getByLabelText('Nouveau mot de passe'), 'un-bon-mot-de-passe');
    await user.type(screen.getByLabelText('Confirmer le mot de passe'), 'un-bon-mot-de-passe');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    expect(await screen.findByRole('button', { name: 'Enregistrer le mot de passe (2 s)' })).toBeDisabled();
    await advance(3000);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
  it('mineur 6 : texte de demonstration par cle, en anglais aussi', () => {
    setLocale('en');
    vi.stubEnv('VITE_MOCK', '1');
    renderApp(
      <Routes>
        <Route path="/admin/login" element={<Login />} />
      </Routes>,
      '/admin/login',
    );
    expect(screen.getByText('Demo accounts (password: demo-motdepasse)')).toBeInTheDocument();
    vi.unstubAllEnvs();
  });
});

describe('mineur 4 : lien de demonstration', () => {
  const O = 'https://app.exemple.org';
  it.each([
    ['/compte/nouveau-mot-de-passe#t=abc', { dev: true, mock: false }, '/compte/nouveau-mot-de-passe#t=abc'],
    [`${O}/compte/x#t=abc`, { dev: false, mock: true }, '/compte/x#t=abc'],
    ['/compte/x#t=abc', { dev: false, mock: false }, null],
    ['https://evil.example/compte/x#t=abc', { dev: true, mock: true }, null],
    ['//evil.example/x', { dev: true, mock: true }, null],
    ['javascript:alert(1)', { dev: true, mock: true }, null],
    [undefined, { dev: true, mock: true }, null],
  ])('devLinkHref(%s, %j)', (link, env, expected) => {
    expect(devLinkHref(link, env, O)).toBe(expected);
  });
});
