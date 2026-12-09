import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { Route, Routes, useLocation } from 'react-router';
import { session } from '../../api/session';
import { DEMO_PASSWORD } from '../../mocks/demo';
import userEvent from '@testing-library/user-event';
import { setTransport, type Transport } from '../../api/client';
import { memorySession, newUuid, signupApi } from '../../api/signup';
import { mockTransport } from '../../mocks/server';
import { resetSignup } from '../../mocks/signup';
import { expectNoSeriousViolations } from '../../test/a11y';
import { renderApp } from '../../test/utils';
import { buildBody } from './Signup';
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

beforeEach(() => {
  resetSignup();
  memorySession.clear();
  session.clear('logout');
});
afterEach(() => {
  setTransport(null);
  memorySession.clear();
  session.clear('logout');
});

describe('Connexion du site', () => {
  it('connecte avec e-mail et mot de passe ; jetons en mémoire seulement, jamais localStorage, jamais X-RF-Replay', async () => {
    await register(true);
    const calls = spy();
    const user = userEvent.setup();
    renderApp(<SiteLogin />, '/connexion');
    await user.type(screen.getByLabelText('Téléphone ou e-mail'), 'Awa@Exemple.cm');
    await user.type(screen.getByLabelText('Mot de passe'), 'une phrase facile');
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByRole('heading', { name: 'Vous êtes connecté' })).toBeInTheDocument();
    expect(memorySession.active).toBe(true);
    expect(localStorage.length).toBe(0);
    for (const c of calls) expect(Object.keys(c.headers).map((h) => h.toLowerCase())).not.toContain('x-rf-replay');
    expect(calls.find((c) => c.url.endsWith('/auth/login'))!.body).toEqual({ identifier: 'awa@exemple.cm', password: 'une phrase facile' });
    await user.click(screen.getByRole('button', { name: 'Me déconnecter' }));
    expect(memorySession.active).toBe(false);
    expect(screen.getByRole('heading', { name: 'Se connecter' })).toBeInTheDocument();
  });

  it('identifiant sans « + » ni adresse : refusé avant tout envoi (aucun pays supposé)', async () => {
    const calls = spy();
    const user = userEvent.setup();
    renderApp(<SiteLogin />, '/connexion');
    await user.type(screen.getByLabelText('Téléphone ou e-mail'), '699123456');
    await user.type(screen.getByLabelText('Mot de passe'), 'x');
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByText(/Saisissez une adresse e-mail, ou un numéro précédé de l’indicatif/)).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it('mot de passe faux : message unique du contrat', async () => {
    await register(true);
    spy();
    const user = userEvent.setup();
    renderApp(<SiteLogin />, '/connexion');
    await user.type(screen.getByLabelText('Téléphone ou e-mail'), 'awa@exemple.cm');
    await user.type(screen.getByLabelText('Mot de passe'), 'mauvais mot de passe');
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByText('Identifiant ou mot de passe incorrect. Vous venez de vous inscrire ? Ouvrez d’abord le lien reçu par e-mail.')).toBeInTheDocument();
    expect(memorySession.active).toBe(false);
  });

  it('inscription en attente (lien non cliqué) : le 401 unique du contrat, aucune session, aucun renvoi lié à l’identifiant', async () => {
    await register(false);
    const calls = spy();
    const user = userEvent.setup();
    renderApp(<SiteLogin />, '/connexion');
    await user.type(screen.getByLabelText('Téléphone ou e-mail'), 'awa@exemple.cm');
    await user.type(screen.getByLabelText('Mot de passe'), 'une phrase facile');
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByText(/Vous venez de vous inscrire \? Ouvrez d’abord le lien reçu par e-mail\./)).toBeInTheDocument();
    expect(memorySession.active).toBe(false);
    expect(screen.queryByRole('button', { name: /Renvoyer/ })).toBeNull();
    expect(calls.some((c) => c.url.endsWith('/email/resend'))).toBe(false);
  });

  it('403 AUTH-EMAIL-UNVERIFIED : texte du contrat, sans bouton de renvoi', async () => {
    spy((c) => (c.url.endsWith('/auth/login') ? new Response(JSON.stringify({ error: { code: 'FORBIDDEN', message: 'x', details: { rule: 'AUTH-EMAIL-UNVERIFIED' } } }), { status: 403 }) : null));
    const user = userEvent.setup();
    renderApp(<SiteLogin />, '/connexion');
    await user.type(screen.getByLabelText('Téléphone ou e-mail'), 'awa@exemple.cm');
    await user.type(screen.getByLabelText('Mot de passe'), 'une phrase facile');
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByText('Ce compte n’est pas encore confirmé. Utilisez le lien reçu par e-mail ou contactez le support.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Renvoyer/ })).toBeNull();
  });

  it('429 : attente affichée et bouton bloqué', async () => {
    spy((c) => (c.url.endsWith('/auth/login') ? new Response(JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'x', details: { rule: 'AUTH-RATE', retry_after_s: 120 } } }), { status: 429 }) : null));
    const user = userEvent.setup();
    renderApp(<SiteLogin />, '/connexion');
    await user.type(screen.getByLabelText('Téléphone ou e-mail'), 'awa@exemple.cm');
    await user.type(screen.getByLabelText('Mot de passe'), 'x');
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByText('Trop d’essais. Réessayez dans 2 min.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Se connecter \(dans 2 min\)/ })).toBeDisabled();
  });

  it('liens : mot de passe oublié, créer un compte ; accessibilité sans violation sérieuse', async () => {
    spy();
    const { container } = renderApp(<SiteLogin />, '/connexion');
    expect(screen.getByRole('link', { name: 'Mot de passe oublié ?' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Créer un compte' })).toHaveAttribute('href', '/inscription');
    await expectNoSeriousViolations(container);
  });

  it('style du site public : en-tête et pied du site, carte, bouton lime, ni AuthShell ni « Espace d’administration »', () => {
    spy();
    const { container } = renderApp(<SiteLogin />, '/connexion');
    expect(screen.getByRole('banner')).toBeInTheDocument();
    expect(screen.getByRole('contentinfo')).toBeInTheDocument();
    expect(container.querySelector('.signup-card')).not.toBeNull();
    expect(container.querySelector('.login-side')).toBeNull();
    expect(screen.getByRole('button', { name: 'Se connecter' })).toHaveClass('pill-lime');
    expect(container.textContent).not.toMatch(/Espace d’administration/);
  });

  it('refonte : panneau de marque (3 bénéfices), bouton Afficher/Masquer, mot de passe oublié près du champ, bloc création de compte', async () => {
    spy();
    const user = userEvent.setup();
    const { container } = renderApp(<SiteLogin />, '/connexion');
    const brand = screen.getByRole('complementary', { name: 'Pourquoi RecallFarm' });
    expect(brand.querySelectorAll('li')).toHaveLength(3);
    expect(brand.textContent).toMatch(/sans réseau/);
    const pw = screen.getByLabelText('Mot de passe');
    const toggle = screen.getByRole('button', { name: 'Afficher le mot de passe' });
    expect(toggle).toHaveTextContent('Afficher');
    expect(pw).toHaveAttribute('type', 'password');
    await user.click(toggle);
    expect(pw).toHaveAttribute('type', 'text');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(toggle).toHaveTextContent('Masquer');
    expect(pw.closest('.sf')!.contains(screen.getByRole('link', { name: 'Mot de passe oublié ?' }))).toBe(true);
    expect(container.querySelector('.lg-new')).toContainElement(screen.getByRole('link', { name: 'Créer un compte' }));
  });

  describe('après connexion : console ou écran de fin', () => {
    function Where() {
      const l = useLocation();
      return <p data-testid="where">{l.pathname + l.search + l.hash}</p>;
    }
    async function loginAs(identifier: string, password: string) {
      const user = userEvent.setup();
      renderApp(
        <Routes>
          <Route path="/connexion" element={<SiteLogin />} />
          <Route path="/admin" element={<Where />} />
        </Routes>,
        '/connexion',
      );
      await user.type(screen.getByLabelText('Téléphone ou e-mail'), identifier);
      await user.type(screen.getByLabelText('Mot de passe'), password);
      await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    }

    it('administrateur de plateforme : emmené dans /admin, session de la console ouverte, aucun jeton dans l’URL ni en mémoire du site', async () => {
      setTransport(mockTransport);
      await loginAs('+237690000009', DEMO_PASSWORD);
      expect((await screen.findByTestId('where')).textContent).toBe('/admin');
      expect(session.isAuthenticated).toBe(true);
      expect(session.accessToken).toBeTruthy();
      expect(memorySession.active).toBe(false);
      expect(screen.queryByRole('heading', { name: 'Vous êtes connecté' })).toBeNull();
    });

    it('membre d’une organisation sans rôle de plateforme : emmené dans /admin', async () => {
      setTransport(mockTransport);
      await loginAs('+237690000002', DEMO_PASSWORD);
      expect((await screen.findByTestId('where')).textContent).toBe('/admin');
      expect(session.isAuthenticated).toBe(true);
    });

    it('rôle de plateforme seul (parametrage) : emmené dans /admin', async () => {
      setTransport(mockTransport);
      await loginAs('+237690000003', DEMO_PASSWORD);
      expect((await screen.findByTestId('where')).textContent).toBe('/admin');
    });

    it('éleveur sans accès console : écran de fin, rien dans la console, rien dans localStorage', async () => {
      setTransport(mockTransport);
      await loginAs('+237690000001', DEMO_PASSWORD);
      expect(await screen.findByRole('heading', { name: 'Vous êtes connecté' })).toBeInTheDocument();
      expect(screen.getByText(/application Android, même sans réseau/)).toBeInTheDocument();
      expect(screen.getByRole('complementary', { name: 'Pourquoi RecallFarm' })).toBeInTheDocument();
      expect(screen.queryByTestId('where')).toBeNull();
      expect(session.isAuthenticated).toBe(false);
      expect(memorySession.active).toBe(true);
      expect(localStorage.length).toBe(0);
    });

    it('réponse de connexion sans rôles ni adhésions : lecture de GET /me avec le jeton, avant toute session', async () => {
      const calls = spy((c) => {
        if (c.url.endsWith('/auth/login')) return new Response(JSON.stringify({ access_token: 'a1', refresh_token: 'r1', token_type: 'Bearer', expires_in: 900, user: { id: 'u1' } }), { status: 200 });
        if (c.url.endsWith('/me')) return new Response(JSON.stringify({ id: 'u1', phone: '', name: '', language: 'fr', platform_roles: ['platform_admin'], memberships: [], farms: [] }), { status: 200 });
        return null;
      });
      await loginAs('+237690000009', 'x');
      expect((await screen.findByTestId('where')).textContent).toBe('/admin');
      const me = calls.find((c) => c.url.endsWith('/me'))!;
      expect(me.headers.Authorization).toBe('Bearer a1');
      expect(session.refreshToken).toBe('r1');
    });

    it('profil illisible : écran éleveur par prudence, pas de session console', async () => {
      spy((c) => {
        if (c.url.endsWith('/auth/login')) return new Response(JSON.stringify({ access_token: 'a1', refresh_token: 'r1', token_type: 'Bearer', expires_in: 900, user: { id: 'u1' } }), { status: 200 });
        if (c.url.endsWith('/me')) return new Response(JSON.stringify({ error: { code: 'SERVER_ERROR', message: 'x' } }), { status: 500 });
        return null;
      });
      await loginAs('+237690000009', 'x');
      expect(await screen.findByRole('heading', { name: 'Vous êtes connecté' })).toBeInTheDocument();
      expect(session.isAuthenticated).toBe(false);
    });

    it('lien de téléchargement absent sans VITE_APP_DOWNLOAD_URL', async () => {
      setTransport(mockTransport);
      await loginAs('+237690000001', DEMO_PASSWORD);
      expect(await screen.findByText(/lien de téléchargement de l’application arrive bientôt/)).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /Télécharger/ })).toBeNull();
    });

    it('lien de téléchargement présent quand la variable de construction est définie', async () => {
      vi.stubEnv('VITE_APP_DOWNLOAD_URL', 'https://exemple.cm/app.apk');
      try {
        setTransport(mockTransport);
        await loginAs('+237690000001', DEMO_PASSWORD);
        expect(await screen.findByRole('link', { name: 'Télécharger l’application Android' })).toHaveAttribute('href', 'https://exemple.cm/app.apk');
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });
});
