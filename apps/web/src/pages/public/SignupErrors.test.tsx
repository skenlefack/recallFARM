import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setTransport, type Transport } from '../../api/client';
import { mockTransport } from '../../mocks/server';
import { resetSignup } from '../../mocks/signup';
import { renderApp } from '../../test/utils';
import Signup from './Signup';

beforeEach(() => resetSignup());
afterEach(() => setTransport(null));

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

type User = ReturnType<typeof userEvent.setup>;

async function chooseCountry(user: User, code = 'CM') {
  await user.selectOptions(await screen.findByLabelText('Pays'), code);
}

async function fill(user: User, phone = '6 99 12 34 56') {
  await user.type(await screen.findByLabelText('Numéro de téléphone'), phone);
  await user.type(screen.getByLabelText('Adresse e-mail'), 'awa@exemple.cm');
  await user.type(screen.getByLabelText('Mot de passe'), 'une phrase facile');
  await user.click(screen.getByLabelText(/J’accepte les conditions d’utilisation/));
}

const rateBody = (rule: string, s: number) => new Response(JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'x', details: { rule, retry_after_s: s } } }), { status: 429 });

describe('Inscription : erreurs et mentions', () => {
  it('SIGNUP-IDEMPOTENCY : message, puis nouvel identifiant à la relance même si rien n’a changé', async () => {
    let first = true;
    const calls = spy((c) => {
      if (c.url.endsWith('/auth/register') && first) {
        first = false;
        return new Response(JSON.stringify({ error: { code: 'CONFLICT', message: 'x', details: { rule: 'SIGNUP-IDEMPOTENCY' } } }), { status: 409 });
      }
      return null;
    });
    const user = userEvent.setup();
    renderApp(<Signup />, '/inscription');
    await chooseCountry(user);
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));
    expect(await screen.findByText(/avait déjà été envoyée avec d’autres informations/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));
    await screen.findByRole('heading', { name: 'Vérifiez votre boîte mail' });
    const ids = calls.filter((c) => c.url.endsWith('/auth/register')).map((c) => (c.body as { id: string }).id);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('AUTH-BUSY : le message garde « service sollicité » quand le décompte est écoulé', async () => {
    spy((c) => (c.url.endsWith('/auth/register') ? rateBody('AUTH-BUSY', 1) : null));
    const user = userEvent.setup();
    renderApp(<Signup />, '/inscription');
    await chooseCountry(user);
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));
    expect(await screen.findByText('Le service est très sollicité. Réessayez dans 1 s.')).toBeInTheDocument();
    expect(await screen.findByText('Le service est très sollicité. Réessayez dans un instant.', undefined, { timeout: 4000 })).toBeInTheDocument();
  });

  it('SIGNUP-RATE : le message garde « trop de demandes » quand le décompte est écoulé', async () => {
    spy((c) => (c.url.endsWith('/auth/register') ? rateBody('SIGNUP-RATE', 1) : null));
    const user = userEvent.setup();
    renderApp(<Signup />, '/inscription');
    await chooseCountry(user);
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));
    expect(await screen.findByText('Trop de demandes pour le moment. Réessayez dans quelques minutes.', undefined, { timeout: 4000 })).toBeInTheDocument();
  });

  it('SIGNUP-COUNTRY : « Ce numéro n’est pas valide pour le pays choisi. »', async () => {
    spy();
    const user = userEvent.setup();
    renderApp(<Signup />, '/inscription');
    await chooseCountry(user);
    await fill(user, '6 99 12 99 99');
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));
    expect(await screen.findByText('Ce numéro n’est pas valide pour le pays choisi.')).toBeInTheDocument();
  });

  it('« Votre essai gratuit commence quand vous confirmez votre adresse » : seulement si le pays a un essai', async () => {
    spy();
    const user = userEvent.setup();
    const first = renderApp(<Signup />, '/inscription');
    await chooseCountry(user);
    expect(await screen.findByText('Votre essai gratuit commence quand vous confirmez votre adresse.')).toBeInTheDocument();
    first.unmount();
    spy((c) => (c.url.includes('/plans') ? new Response(JSON.stringify({ country: 'SN', currency: 'XOF', data: [], next_cursor: null, trial: null }), { status: 200 }) : null));
    renderApp(<Signup />, '/inscription');
    await chooseCountry(user, 'SN');
    await waitFor(() => expect(screen.queryByText(/Votre essai gratuit commence/)).toBeNull());
  });

  it('une seule annonce : les erreurs de champ ne sont pas des alertes, seule la bannière l’est', async () => {
    spy();
    const user = userEvent.setup();
    renderApp(<Signup />, '/inscription');
    await chooseCountry(user);
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));
    await screen.findByText('Corrigez les champs signalés pour continuer.');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });
});
