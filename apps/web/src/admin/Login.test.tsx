import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { setTransport, type Transport } from '../api/client';
import { setLocale } from '../lib/i18n';
import { session } from '../api/session';
import { mockTransport } from '../mocks/server';
import { renderApp } from '../test/utils';
import { advance, apiError, json } from './authTestkit';
import Login from './pages/Login';

afterEach(() => {
  setTransport(null);
  session.clear();
  setLocale('fr');
  vi.useRealTimers();
});

describe('connexion : redirection apres succes', () => {
  it.each([
    ['//evil.com', 'Tableau atteint'],
    ['https://x', 'Tableau atteint'],
    ['/admin/studio', 'Studio atteint'],
  ])('apres connexion, ?next=%s mene a un ecran interne', async (next, expected) => {
    setTransport(mockTransport);
    session.setTokens('mock-at.u-aicha.1', 'mock-rt.u-aicha.1', 'login');
    renderApp(
      <Routes>
        <Route path="/admin/login" element={<Login />} />
        <Route path="/admin" element={<p>Tableau atteint</p>} />
        <Route path="/admin/studio" element={<p>Studio atteint</p>} />
        <Route path="*" element={<p>Hors application</p>} />
      </Routes>,
      `/admin/login?next=${encodeURIComponent(next)}`,
    );
    expect(await screen.findByText(expected)).toBeInTheDocument();
  });
});

/** Transport espion : note les corps de /auth/login et repond avec `answer` (ou avec le mock). */
function loginTransport(answer?: (n: number) => Response) {
  const sent: Array<Record<string, unknown>> = [];
  const tr: Transport = (m, u, i) => {
    if (m === 'POST' && u === '/v1/auth/login') {
      sent.push(JSON.parse(String(i.body)) as Record<string, unknown>);
      if (answer) return Promise.resolve(answer(sent.length));
    }
    return mockTransport(m, u, i);
  };
  setTransport(tr);
  return sent;
}

function renderLogin(route = '/admin/login') {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  renderApp(
    <Routes>
      <Route path="/admin/login" element={<Login />} />
      <Route path="/admin" element={<p>Tableau atteint</p>} />
      <Route path="/admin/mot-de-passe-oublie" element={<p>Ecran oubli</p>} />
    </Routes>,
    route,
  );
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
}

async function fill(user: ReturnType<typeof userEvent.setup>, id: string, pw: string) {
  await user.type(screen.getByLabelText('Téléphone ou e-mail'), id);
  await user.type(screen.getByLabelText('Mot de passe'), pw);
  await user.click(screen.getByRole('button', { name: 'Se connecter' }));
}

const BAD = () => apiError(401, 'UNAUTHENTICATED', 'AUTH-INVALID-CREDENTIALS');

describe('connexion par mot de passe', () => {
  it('formulaire : champs etiquetes, autocomplete username / current-password, lien oubli, aucun parcours par code', () => {
    loginTransport();
    renderLogin();
    expect(screen.getByLabelText('Téléphone ou e-mail')).toHaveAttribute('autocomplete', 'username');
    const pw = screen.getByLabelText('Mot de passe');
    expect(pw).toHaveAttribute('autocomplete', 'current-password');
    expect(pw).toHaveAttribute('type', 'password');
    expect(screen.getByRole('link', { name: 'Mot de passe oublié ?' })).toHaveAttribute('href', '/admin/mot-de-passe-oublie');
    expect(screen.queryByText(/code/i)).toBeNull();
  });

  it('afficher / masquer : etat annonce par aria-pressed', async () => {
    loginTransport();
    const user = renderLogin();
    const toggle = screen.getByRole('button', { name: 'Afficher le mot de passe' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Mot de passe')).toHaveAttribute('type', 'text');
  });

  it('succes par numero : E.164 envoye, session ouverte, redirection', async () => {
    const sent = loginTransport();
    const user = renderLogin();
    await fill(user, '+237 6 90 00 00 02', 'demo-motdepasse');
    expect(await screen.findByText('Tableau atteint')).toBeInTheDocument();
    expect(sent).toEqual([{ identifier: '+237690000002', password: 'demo-motdepasse' }]);
    expect(session.isAuthenticated).toBe(true);
  });

  it('prefixe 00 converti en +, adresse e-mail nettoyee et mise en minuscules', async () => {
    const sent = loginTransport(BAD);
    const user = renderLogin();
    await fill(user, '00237690000002', 'x');
    await waitFor(() => expect(sent).toHaveLength(1));
    await user.clear(screen.getByLabelText('Téléphone ou e-mail'));
    await user.type(screen.getByLabelText('Téléphone ou e-mail'), ' Aicha@Exemple.ORG ');
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[0]).toMatchObject({ identifier: '+237690000002' });
    expect(sent[1]).toMatchObject({ identifier: 'aicha@exemple.org' });
  });

  it('numero sans indicatif : refuse a l ecran, aucun pays suppose, rien n est envoye', async () => {
    const sent = loginTransport();
    const user = renderLogin();
    await fill(user, '690000002', 'demo-motdepasse');
    expect(await screen.findByRole('alert')).toHaveTextContent('indicatif du pays');
    const id = screen.getByLabelText('Téléphone ou e-mail');
    expect(id).toHaveAttribute('aria-invalid', 'true');
    expect(id).toHaveAccessibleDescription(/indicatif du pays/);
    expect(sent).toHaveLength(0);
  });

  it('mot de passe vide : message sur le champ, rien n est envoye', async () => {
    const sent = loginTransport();
    const user = renderLogin();
    await user.type(screen.getByLabelText('Téléphone ou e-mail'), '+237690000002');
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Saisissez votre mot de passe.');
    expect(sent).toHaveLength(0);
  });

  it('401 : un seul message neutre, le texte du serveur n est pas affiche', async () => {
    loginTransport(BAD);
    const user = renderLogin();
    await fill(user, '+237690000002', 'faux');
    const a = await screen.findByRole('alert');
    expect(a).toHaveTextContent('Identifiant ou mot de passe incorrect. Pas encore de mot de passe ? Utilisez « Mot de passe oublié ».');
    expect(a).not.toHaveTextContent('brut du serveur');
    expect(session.isAuthenticated).toBe(false);
  });

  it('403 e-mail non confirme', async () => {
    loginTransport(() => apiError(403, 'FORBIDDEN', 'AUTH-EMAIL-UNVERIFIED'));
    const user = renderLogin();
    await fill(user, '+237690000002', 'bon');
    expect(await screen.findByRole('alert')).toHaveTextContent('adresse e-mail n’est pas encore confirmée');
  });

  it('403 compte inactif', async () => {
    loginTransport(() => apiError(403, 'FORBIDDEN', 'AUTH-ACCOUNT-INACTIVE'));
    const user = renderLogin();
    await fill(user, '+237690000002', 'bon');
    expect(await screen.findByRole('alert')).toHaveTextContent('suspendu ou fermé');
  });

  it('429 : bouton desactive avec le delai, lien « oublie » reste actif, reprise apres le delai', async () => {
    loginTransport((n) => (n === 1 ? apiError(429, 'RATE_LIMITED', 'AUTH-RATE', { retry_after_s: 90 }) : BAD()));
    const user = renderLogin();
    await fill(user, '+237690000002', 'x');
    expect(await screen.findByRole('alert')).toHaveTextContent('Trop d’essais. Réessayez dans 2 min.');
    expect(screen.getByRole('button', { name: 'Se connecter (dans 2 min)' })).toBeDisabled();
    expect(screen.getByRole('link', { name: 'Mot de passe oublié ?' })).toBeVisible();
    await advance(31_000);
    expect(screen.getByRole('button', { name: 'Se connecter (dans 59 s)' })).toBeDisabled();
    await advance(60_000);
    expect(await screen.findByRole('button', { name: 'Se connecter' })).toBeEnabled();
  });

  it('429 sans retry_after_s : 60 s par defaut', async () => {
    loginTransport(() => json(429, { error: { code: 'RATE_LIMITED', message: 'x' } }));
    const user = renderLogin();
    await fill(user, '+237690000002', 'x');
    expect(await screen.findByRole('button', { name: 'Se connecter (dans 60 s)' })).toBeDisabled();
  });

  it('AUTH-BUSY : service sollicite, attente de 5 s', async () => {
    loginTransport(() => apiError(429, 'RATE_LIMITED', 'AUTH-BUSY', { retry_after_s: 5 }));
    const user = renderLogin();
    await fill(user, '+237690000002', 'x');
    expect(await screen.findByRole('alert')).toHaveTextContent('Le service est très sollicité. Réessayez dans 5 s.');
    expect(screen.getByRole('button', { name: 'Se connecter (dans 5 s)' })).toBeDisabled();
  });

  it('erreur serveur : message generique', async () => {
    loginTransport(() => json(500, { error: { code: 'SERVER_ERROR', message: 'boom' } }));
    const user = renderLogin();
    await fill(user, '+237690000002', 'x');
    expect(await screen.findByRole('alert')).toHaveTextContent('Connexion impossible pour le moment.');
  });

  it('?reset=1 annonce le succes ; ?expired=1 annonce la session expiree', () => {
    loginTransport();
    renderLogin('/admin/login?reset=1&expired=1');
    const statuses = screen.getAllByRole('status').map((n) => n.textContent);
    expect(statuses).toEqual(expect.arrayContaining(['Votre mot de passe est enregistré. Connectez-vous avec.', 'Votre session a expiré. Reconnectez-vous pour continuer.']));
  });

  it('en anglais : tous les textes passent par les cles', () => {
    setLocale('en');
    loginTransport();
    renderLogin();
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByLabelText('Phone or e-mail')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Forgot your password?' })).toBeInTheDocument();
  });
});

describe('mock /auth/login', () => {
  const call = (body: unknown) => mockTransport('POST', '/v1/auth/login', { headers: {}, body: JSON.stringify(body) });
  it('422 sans champ, 401 mot de passe faux, 429 apres 5 echecs, 200 forme du contrat', async () => {
    expect((await call({})).status).toBe(422);
    for (let i = 0; i < 5; i++) expect((await call({ identifier: '+237690000011', password: 'faux' })).status).toBe(401);
    expect((await call({ identifier: '+237690000011', password: 'faux' })).status).toBe(429);
    const ok = await call({ identifier: '+237690000002', password: 'demo-motdepasse' });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ token_type: 'Bearer', expires_in: 900 });
  });
});
