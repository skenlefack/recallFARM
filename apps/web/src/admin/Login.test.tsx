import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { setTransport, type Transport } from '../api/client';
import { setLocale } from '../lib/i18n';
import { session } from '../api/session';
import { mockTransport } from '../mocks/server';
import { renderApp } from '../test/utils';
import Login from './pages/Login';

afterEach(() => {
  setTransport(null);
  session.clear();
  setLocale('fr');
  vi.useRealTimers();
});

describe('OTP login', () => {
  it('requests a code, shows the dev code hint, verifies and stores the session', async () => {
    setTransport(mockTransport);
    renderApp(
      <Routes>
        <Route path="/admin/login" element={<Login />} />
        <Route path="/admin" element={<p>Tableau atteint</p>} />
      </Routes>,
      '/admin/login',
    );
    await userEvent.type(screen.getByLabelText('Numéro de téléphone'), '690000002');
    await userEvent.click(screen.getByRole('button', { name: 'Recevoir le code' }));
    expect(await screen.findByText(/le code est/)).toHaveTextContent('123456');
    await userEvent.type(screen.getByLabelText('Code reçu par SMS'), '000000');
    await userEvent.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/code incorrect/i);
    await userEvent.clear(screen.getByLabelText('Code reçu par SMS'));
    await userEvent.type(screen.getByLabelText('Code reçu par SMS'), '123456');
    await userEvent.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByText('Tableau atteint')).toBeInTheDocument();
    expect(session.isAuthenticated).toBe(true);
  });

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

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Transport espion : note les corps de otp/request, repond comme le serveur (reponse identique quel que soit le canal). */
function spyTransport(opts: { retryAfter?: number; failFrom?: number; failAfterS?: number } = {}) {
  const sent: Array<Record<string, unknown>> = [];
  const tr: Transport = (m, u, i) => {
    if (m === 'POST' && u.endsWith('/auth/otp/request')) {
      sent.push(JSON.parse(String(i.body)) as Record<string, unknown>);
      if (opts.failFrom !== undefined && sent.length >= opts.failFrom) {
        const details = opts.failAfterS === undefined ? {} : { retry_after_s: opts.failAfterS };
        return Promise.resolve(json(429, { error: { code: 'RATE_LIMITED', message: 'brut', details } }));
      }
      return Promise.resolve(json(200, { sent: true, retry_after_s: opts.retryAfter ?? 30 }));
    }
    return mockTransport(m, u, i);
  };
  setTransport(tr);
  return sent;
}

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

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

async function start(user: ReturnType<typeof userEvent.setup>, channel: 'sms' | 'email') {
  await user.type(screen.getByLabelText('Numéro de téléphone'), '690000002');
  if (channel === 'email') await user.click(screen.getByRole('radio', { name: 'Recevoir le code par e-mail' }));
  await user.click(screen.getByRole('button', { name: 'Recevoir le code' }));
}

describe('OTP login : canal du code', () => {
  it('propose SMS par defaut et e-mail, en groupe nomme', () => {
    spyTransport();
    renderLogin();
    expect(screen.getByRole('group', { name: 'Comment recevoir le code ?' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Recevoir le code par SMS' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Recevoir le code par e-mail' })).not.toBeChecked();
  });

  it('SMS par defaut : le corps reste { phone } seul (compatible avec l API actuelle)', async () => {
    const sent = spyTransport();
    const user = renderLogin();
    await start(user, 'sms');
    expect(await screen.findByText(/Code envoyé par SMS/)).toBeInTheDocument();
    expect(sent).toEqual([{ phone: '+237690000002' }]);
  });

  it('e-mail : corps avec channel email, message neutre relie au champ du code, sans le numero', async () => {
    const sent = spyTransport();
    const user = renderLogin();
    await start(user, 'email');
    const msg = await screen.findByText(/Si une adresse e-mail est enregistrée sur ce compte/);
    expect(msg).toHaveTextContent('Pensez à regarder dans les courriers indésirables.');
    expect(msg).not.toHaveTextContent('690');
    expect(sent).toEqual([{ phone: '+237690000002', channel: 'email' }]);
    const input = screen.getByLabelText('Code reçu par e-mail');
    await waitFor(() => expect(input).toHaveFocus());
    expect(input).toHaveAccessibleDescription(/Si une adresse e-mail est enregistrée/);
    expect(screen.getByRole('button', { name: 'Modifier' }).closest('#login-sent')).toBeNull();
  });

  it('renvoi : garde le canal e-mail, desactive pendant le delai, annonce « Nouveau code envoye »', async () => {
    const sent = spyTransport({ retryAfter: 5 });
    const user = renderLogin();
    await start(user, 'email');
    expect(await screen.findByRole('button', { name: 'Renvoyer le code dans 5 s' })).toBeDisabled();
    await advance(5200);
    await user.click(await screen.findByRole('button', { name: 'Renvoyer le code' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({ phone: '+237690000002', channel: 'email' });
    await waitFor(() => expect(screen.getAllByRole('status').some((n) => n.textContent === 'Nouveau code envoyé.')).toBe(true));
  });

  it('bascule de canal : SMS vers e-mail puis retour, attente dans le libelle', async () => {
    const sent = spyTransport({ retryAfter: 5 });
    const user = renderLogin();
    await start(user, 'sms');
    expect(await screen.findByRole('button', { name: 'Recevoir plutôt par e-mail (dans 5 s)' })).toBeDisabled();
    await advance(5200);
    await user.click(await screen.findByRole('button', { name: 'Recevoir plutôt par e-mail' }));
    expect(await screen.findByText(/Si une adresse e-mail est enregistrée/)).toBeInTheDocument();
    await advance(5200);
    await user.click(await screen.findByRole('button', { name: 'Recevoir plutôt par SMS' }));
    expect(await screen.findByText(/Code envoyé par SMS/)).toBeInTheDocument();
    expect(sent).toEqual([{ phone: '+237690000002' }, { phone: '+237690000002', channel: 'email' }, { phone: '+237690000002' }]);
  });

  it('429 au renvoi : alerte unique, renvoi ET bascule bloques le temps indique, canal inchange', async () => {
    const sent = spyTransport({ retryAfter: 1, failFrom: 2, failAfterS: 600 });
    const user = renderLogin();
    await start(user, 'email');
    await advance(1200);
    await user.click(await screen.findByRole('button', { name: 'Renvoyer le code' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Trop de demandes de code pour ce numéro. Réessayez dans 10 min.');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Renvoyer le code dans 10 min' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Recevoir plutôt par SMS (dans 10 min)' })).toBeDisabled();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({ phone: '+237690000002', channel: 'email' });
    expect(screen.getByText(/Si une adresse e-mail est enregistrée/)).toBeInTheDocument();
  });

  it('429 sans retry_after_s : attente de 60 s par defaut', async () => {
    spyTransport({ retryAfter: 1, failFrom: 2 });
    const user = renderLogin();
    await start(user, 'sms');
    await advance(1200);
    await user.click(await screen.findByRole('button', { name: 'Renvoyer le code' }));
    expect(await screen.findByRole('button', { name: 'Renvoyer le code dans 60 s' })).toBeDisabled();
  });

  it('« Modifier » efface l erreur de demande', async () => {
    spyTransport({ retryAfter: 1, failFrom: 2, failAfterS: 600 });
    const user = renderLogin();
    await start(user, 'sms');
    await advance(1200);
    await user.click(await screen.findByRole('button', { name: 'Renvoyer le code' }));
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Modifier' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('429 puis « Modifier » : « Recevoir le code » reste bloque ; changer le numero le debloque', async () => {
    spyTransport({ retryAfter: 1, failFrom: 2, failAfterS: 600 });
    const user = renderLogin();
    await start(user, 'sms');
    await advance(1200);
    await user.click(await screen.findByRole('button', { name: 'Renvoyer le code' }));
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Modifier' }));
    expect(screen.getByRole('button', { name: 'Recevoir le code (dans 10 min)' })).toBeDisabled();
    await user.type(screen.getByLabelText('Numéro de téléphone'), '1');
    expect(screen.getByRole('button', { name: 'Recevoir le code' })).toBeEnabled();
  });

  it('429 des la premiere demande : bouton bloque avec l attente', async () => {
    const sent = spyTransport({ failFrom: 1, failAfterS: 90 });
    const user = renderLogin();
    await start(user, 'sms');
    expect(await screen.findByRole('button', { name: 'Recevoir le code (dans 2 min)' })).toBeDisabled();
    expect(sent).toHaveLength(1);
  });

  it('en anglais : tous les textes de l ecran passent par les cles', async () => {
    setLocale('en');
    const sent = spyTransport();
    const user = renderLogin();
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    await user.type(screen.getByLabelText('Phone number'), '690000002');
    await user.click(screen.getByRole('radio', { name: 'Receive the code by e-mail' }));
    await user.click(screen.getByRole('button', { name: 'Receive the code' }));
    expect(await screen.findByText(/If an e-mail address is registered on this account/)).toBeInTheDocument();
    expect(screen.getByLabelText('Code received by e-mail')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Receive by SMS instead/ })).toBeInTheDocument();
    expect(sent).toEqual([{ phone: '+237690000002', channel: 'email' }]);
  });
});

describe('mock otp/request', () => {
  const call = (body: unknown) => mockTransport('POST', '/v1/auth/otp/request', { headers: {}, body: JSON.stringify(body) });
  it('meme reponse pour sms et e-mail, 422 pour un canal inconnu', async () => {
    const a: unknown = await (await call({ phone: '+237690000002' })).json();
    const b: unknown = await (await call({ phone: '+237690000002', channel: 'email' })).json();
    expect(b).toEqual(a);
    expect((await call({ phone: '+237690000002', channel: 'pigeon' })).status).toBe(422);
  });
});
