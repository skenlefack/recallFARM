import { afterEach, describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { setTransport, type Transport } from '../api/client';
import { session } from '../api/session';
import { mockTransport } from '../mocks/server';
import { renderApp } from '../test/utils';
import Login from './pages/Login';

afterEach(() => {
  setTransport(null);
  session.clear();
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
function spyTransport(opts: { retryAfter?: number; failFrom?: number } = {}) {
  const sent: Array<Record<string, unknown>> = [];
  const tr: Transport = (m, u, i) => {
    if (m === 'POST' && u.endsWith('/auth/otp/request')) {
      sent.push(JSON.parse(String(i.body)) as Record<string, unknown>);
      if (opts.failFrom !== undefined && sent.length >= opts.failFrom) {
        return Promise.resolve(json(429, { error: { code: 'RATE_LIMITED', message: 'brut', details: { retry_after_s: 600 } } }));
      }
      return Promise.resolve(json(200, { sent: true, retry_after_s: opts.retryAfter ?? 30 }));
    }
    return mockTransport(m, u, i);
  };
  setTransport(tr);
  return sent;
}

function renderLogin() {
  renderApp(
    <Routes>
      <Route path="/admin/login" element={<Login />} />
    </Routes>,
    '/admin/login',
  );
}

describe('OTP login : canal du code', () => {
  it('propose SMS par defaut et e-mail, en groupe nomme', async () => {
    spyTransport();
    renderLogin();
    const group = screen.getByRole('group', { name: 'Comment recevoir le code ?' });
    expect(group).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Recevoir le code par SMS' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Recevoir le code par e-mail' })).not.toBeChecked();
  });

  it('SMS par defaut : corps avec channel sms', async () => {
    const sent = spyTransport();
    renderLogin();
    await userEvent.type(screen.getByLabelText('Numéro de téléphone'), '690000002');
    await userEvent.click(screen.getByRole('button', { name: 'Recevoir le code' }));
    expect(await screen.findByText(/Code envoyé par SMS/)).toBeInTheDocument();
    expect(sent).toEqual([{ phone: '+237690000002', channel: 'sms' }]);
  });

  it('e-mail : corps avec channel email, message neutre dans une zone aria-live, sans le numero', async () => {
    const sent = spyTransport();
    renderLogin();
    await userEvent.type(screen.getByLabelText('Numéro de téléphone'), '690000002');
    await userEvent.click(screen.getByRole('radio', { name: 'Recevoir le code par e-mail' }));
    await userEvent.click(screen.getByRole('button', { name: 'Recevoir le code' }));
    const msg = await screen.findByText(/Si une adresse e-mail est enregistrée sur ce compte/);
    expect(msg).toHaveTextContent('Pensez à regarder dans les courriers indésirables.');
    expect(msg).toHaveAttribute('aria-live', 'polite');
    expect(msg).not.toHaveTextContent('690');
    expect(sent).toEqual([{ phone: '+237690000002', channel: 'email' }]);
    expect(screen.getByLabelText('Code reçu par e-mail')).toHaveFocus();
  });

  it('renvoi : garde le canal choisi, une fois le delai ecoule', async () => {
    const sent = spyTransport({ retryAfter: 1 });
    renderLogin();
    await userEvent.type(screen.getByLabelText('Numéro de téléphone'), '690000002');
    await userEvent.click(screen.getByRole('radio', { name: 'Recevoir le code par e-mail' }));
    await userEvent.click(screen.getByRole('button', { name: 'Recevoir le code' }));
    expect(await screen.findByRole('button', { name: /Renvoyer le code dans/ })).toBeDisabled();
    const resend = await screen.findByRole('button', { name: 'Renvoyer le code' }, { timeout: 3000 });
    await userEvent.click(resend);
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({ phone: '+237690000002', channel: 'email' });
  });

  it('bascule de canal : e-mail vers SMS puis SMS vers e-mail', async () => {
    const sent = spyTransport({ retryAfter: 1 });
    renderLogin();
    await userEvent.type(screen.getByLabelText('Numéro de téléphone'), '690000002');
    await userEvent.click(screen.getByRole('button', { name: 'Recevoir le code' }));
    const toEmail = await screen.findByRole('button', { name: 'Recevoir plutôt par e-mail' });
    expect(toEmail).toBeDisabled();
    await waitFor(() => expect(toEmail).toBeEnabled(), { timeout: 3000 });
    await userEvent.click(toEmail);
    expect(await screen.findByText(/Si une adresse e-mail est enregistrée/)).toBeInTheDocument();
    const toSms = await screen.findByRole('button', { name: 'Recevoir plutôt par SMS' });
    await waitFor(() => expect(toSms).toBeEnabled(), { timeout: 3000 });
    await userEvent.click(toSms);
    expect(await screen.findByText(/Code envoyé par SMS/)).toBeInTheDocument();
    expect(sent.map((b) => b.channel)).toEqual(['sms', 'email', 'sms']);
  });

  it('429 au renvoi : message de delai, canal inchange, pas de fuite sur le compte', async () => {
    spyTransport({ retryAfter: 1, failFrom: 2 });
    renderLogin();
    await userEvent.type(screen.getByLabelText('Numéro de téléphone'), '690000002');
    await userEvent.click(screen.getByRole('radio', { name: 'Recevoir le code par e-mail' }));
    await userEvent.click(screen.getByRole('button', { name: 'Recevoir le code' }));
    const resend = await screen.findByRole('button', { name: 'Renvoyer le code' }, { timeout: 3000 });
    await userEvent.click(resend);
    expect(await screen.findByRole('alert')).toHaveTextContent('Trop de demandes de code pour ce numéro. Réessayez dans 10 min.');
    expect(screen.getByText(/Si une adresse e-mail est enregistrée/)).toBeInTheDocument();
  });
});
