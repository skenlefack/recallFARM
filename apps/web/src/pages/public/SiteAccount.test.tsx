import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import userEvent from '@testing-library/user-event';
import { setTransport, type Transport } from '../../api/client';
import { memorySession, newUuid, signupApi } from '../../api/signup';
import { clearResetOrigin, rememberResetOrigin, resetOrigin } from '../../lib/resetOrigin';
import { mockTransport } from '../../mocks/server';
import { resetSignup } from '../../mocks/signup';
import { expectNoSeriousViolations } from '../../test/a11y';
import { renderApp } from '../../test/utils';
import { buildBody } from './Signup';
import { forgetFragmentToken } from '../../lib/fragmentToken';
import ResetPassword from './ResetPassword';
import SiteForgotPassword from './SiteForgotPassword';
import SiteLogin from './SiteLogin';

type Call = { method: string; url: string; headers: Record<string, string>; body: unknown };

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

async function register(confirm: boolean) {
  setTransport(mockTransport);
  const form = { country: 'CM', phone: '', name: '', email: 'awa@exemple.cm', password: 'une phrase facile', cgu: true, sms: false, whatsapp: false, surveillance: false };
  await signupApi.register(buildBody(newUuid(), form, '+237699123456', { cgu: '2026-12', confidentialite: '2026-12' }, 'fr'));
  if (confirm) await signupApi.confirmLink((await signupApi.resend('awa@exemple.cm')).dev_link!.split('#t=')[1], 'une phrase facile');
}

async function signIn(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Téléphone ou e-mail'), 'awa@exemple.cm');
  await user.type(screen.getByLabelText('Mot de passe'), 'une phrase facile');
  await user.click(screen.getByRole('button', { name: 'Se connecter' }));
}

beforeEach(() => {
  resetSignup();
  memorySession.clear();
  clearResetOrigin();
});
afterEach(() => {
  setTransport(null);
  memorySession.clear();
  clearResetOrigin();
});

describe('Compte du site : déconnexion, renvoi, mot de passe oublié', () => {
  it('« Me déconnecter » révoque le jeton de rafraîchissement (POST /auth/logout) et efface la session', async () => {
    await register(true);
    const calls = spy();
    const user = userEvent.setup();
    renderApp(<SiteLogin />, '/connexion');
    await signIn(user);
    await screen.findByRole('heading', { name: 'Vous êtes connecté' });
    await user.click(screen.getByRole('button', { name: 'Me déconnecter' }));
    expect(memorySession.active).toBe(false);
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/auth/logout'))).toBe(true));
    expect((calls.find((c) => c.url.endsWith('/auth/logout'))!.body as { refresh_token: string }).refresh_token).toMatch(/^mock-rt\./);
  });

  it('« Mot de passe oublié » du site : page /mot-de-passe-oublie avec retour à /connexion, origine « site » retenue', async () => {
    spy();
    const user = userEvent.setup();
    const { container } = renderApp(
      <Routes>
        <Route path="/connexion" element={<SiteLogin />} />
        <Route path="/mot-de-passe-oublie" element={<SiteForgotPassword />} />
      </Routes>,
      '/connexion',
    );
    expect(screen.getByRole('link', { name: 'Mot de passe oublié ?' })).toHaveAttribute('href', '/mot-de-passe-oublie');
    await user.click(screen.getByRole('link', { name: 'Mot de passe oublié ?' }));
    expect(await screen.findByRole('link', { name: '← Retour à la connexion' })).toHaveAttribute('href', '/connexion');
    await user.type(screen.getByLabelText('Téléphone ou e-mail'), 'awa@exemple.cm');
    await user.click(screen.getByRole('button', { name: 'Envoyer le lien' }));
    await screen.findByText(/Si un compte correspond/);
    expect(resetOrigin()).toBe('site');
    await expectNoSeriousViolations(container);
  });

  it('le message de réinitialisation s’affiche sur /connexion?reset=1', () => {
    spy();
    renderApp(<SiteLogin />, '/connexion?reset=1');
    expect(screen.getByText('Votre mot de passe est enregistré. Connectez-vous avec.')).toBeInTheDocument();
  });

  it.each([
    ['site', 'Votre mot de passe est enregistré. Connectez-vous avec.'],
    [null, 'Votre mot de passe est enregistré. Connectez-vous avec.'],
    ['admin', null],
  ] as const)('après réinitialisation (origine %s) : retour à la bonne connexion', async (origin, notice) => {
    const token = 'A'.repeat(20) + 'b_-' + '0'.repeat(20);
    if (origin) rememberResetOrigin(origin);
    spy((c) => (c.url.endsWith('/auth/password/reset') ? new Response(JSON.stringify({ status: 'mot_de_passe_change' }), { status: 200 }) : null));
    window.history.replaceState(null, '', `/compte/nouveau-mot-de-passe#t=${token}`);
    const user = userEvent.setup();
    renderApp(
      <Routes>
        <Route path="/compte/nouveau-mot-de-passe" element={<ResetPassword />} />
        <Route path="/connexion" element={<SiteLogin />} />
        <Route path="/admin/login" element={<p>console</p>} />
      </Routes>,
      '/compte/nouveau-mot-de-passe',
    );
    await user.type(await screen.findByLabelText('Nouveau mot de passe'), 'une phrase facile');
    await user.type(screen.getByLabelText('Confirmer le mot de passe'), 'une phrase facile');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    if (notice) expect(await screen.findByText(notice)).toBeInTheDocument();
    else expect(await screen.findByText('console')).toBeInTheDocument();
    expect(resetOrigin()).toBe('site');
    forgetFragmentToken();
    window.history.replaceState(null, '', '/');
  });

  it('« Mot de passe oublié » du site : en-tête du site, carte, aucun AuthShell', async () => {
    spy();
    const { container } = renderApp(<SiteForgotPassword />, '/mot-de-passe-oublie');
    expect(screen.getByRole('banner')).toBeInTheDocument();
    expect(container.querySelector('.signup-card')).not.toBeNull();
    expect(container.querySelector('.login-side')).toBeNull();
    expect(screen.getByRole('button', { name: 'Envoyer le lien' })).toHaveClass('pill-lime');
  });

  it('« Nouveau mot de passe » au style du site : en-tête, carte, bouton lime, aucun AuthShell ; accessibilité', async () => {
    spy();
    window.history.replaceState(null, '', `/compte/nouveau-mot-de-passe#t=${'A'.repeat(20) + 'b_-' + '0'.repeat(20)}`);
    const { container } = renderApp(<ResetPassword />, '/compte/nouveau-mot-de-passe');
    expect(await screen.findByRole('heading', { level: 1, name: 'Choisir un mot de passe' })).toBeInTheDocument();
    expect(screen.getByRole('banner')).toBeInTheDocument();
    expect(container.querySelector('.signup-card')).not.toBeNull();
    expect(container.querySelector('.login-side')).toBeNull();
    expect(screen.getByRole('button', { name: 'Enregistrer le mot de passe' })).toHaveClass('pill-lime');
    await expectNoSeriousViolations(container);
    forgetFragmentToken();
    window.history.replaceState(null, '', '/');
  });
});
