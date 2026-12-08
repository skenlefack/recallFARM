import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setTransport, type Transport } from '../../api/client';
import { signupApi } from '../../api/signup';
import { mockTransport } from '../../mocks/server';
import { resetSignup, setMockSignupOpen } from '../../mocks/signup';
import { expectNoSeriousViolations } from '../../test/a11y';
import { renderApp } from '../../test/utils';
import Signup from './Signup';

type Call = { method: string; url: string; body: unknown };

beforeEach(() => resetSignup());
afterEach(() => {
  setTransport(null);
  resetSignup();
});

function spy(over?: (c: Call) => Response | null): Call[] {
  const calls: Call[] = [];
  const t: Transport = async (method, url, init) => {
    const c: Call = { method, url, body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    return over?.(c) ?? mockTransport(method, url, init);
  };
  setTransport(t);
  return calls;
}

describe('Inscription fermée (Q-WEB-MDP-12)', () => {
  it('fermée au chargement (signup_open = false) : pas de formulaire d’inscription, message et formulaire « Être rappelé », motif site_inscription', async () => {
    setMockSignupOpen(false);
    const calls = spy((c) => (c.url.endsWith('/leads') ? new Response('{}', { status: 201 }) : null));
    const user = userEvent.setup();
    const { container } = renderApp(<Signup />, '/inscription');
    expect(await screen.findByText('L’inscription ouvre bientôt. Laissez vos coordonnées : nous vous préviendrons.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'L’inscription ouvre bientôt' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Mot de passe')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Créer mon compte' })).toBeNull();
    await expectNoSeriousViolations(container);
    await user.type(screen.getByLabelText('Numéro de téléphone'), '+237 6 99 12 34 56');
    await user.click(screen.getByRole('button', { name: 'Être rappelé' }));
    expect(await screen.findByText(/C'est noté/)).toBeInTheDocument();
    expect(calls.find((c) => c.url.endsWith('/leads'))!.body).toEqual({ phone: '+237699123456', source: 'site_inscription' });
    expect(calls.some((c) => c.url.endsWith('/auth/register'))).toBe(false);
  });

  it('ouverte : le formulaire d’inscription s’affiche comme avant', async () => {
    spy();
    renderApp(<Signup />, '/inscription');
    expect(await screen.findByLabelText('Pays')).toBeInTheDocument();
    expect(screen.queryByText(/ouvre bientôt/)).toBeNull();
  });

  it('refus à l’envoi (422 SIGNUP-CLOSED) : le nom et le téléphone saisis passent au formulaire de rappel, rien n’est perdu', async () => {
    // GET /countries dit « ouvert » (indicatif), mais le serveur refuse a l'envoi
    const calls = spy((c) =>
      c.url.endsWith('/auth/register') ? new Response(JSON.stringify({ error: { code: 'BUSINESS_RULE', message: 'x', details: { rule: 'SIGNUP-CLOSED' } } }), { status: 422 }) : c.url.endsWith('/leads') ? new Response('{}', { status: 201 }) : null,
    );
    const user = userEvent.setup();
    renderApp(<Signup />, '/inscription');
    await user.selectOptions(await screen.findByLabelText('Pays'), 'CM');
    await user.type(screen.getByLabelText('Numéro de téléphone'), '6 99 12 34 56');
    await user.type(screen.getByLabelText('Votre nom (facultatif)'), 'Awa Ngo');
    await user.type(screen.getByLabelText('Adresse e-mail'), 'awa@exemple.cm');
    await user.type(screen.getByLabelText('Mot de passe'), 'une phrase facile');
    await user.click(screen.getByLabelText(/J’accepte les conditions d’utilisation/));
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));
    expect(await screen.findByText('L’inscription ouvre bientôt. Laissez vos coordonnées : nous vous préviendrons.')).toBeInTheDocument();
    expect(screen.getByLabelText('Numéro de téléphone')).toHaveValue('+237699123456');
    // le nom saisi est repris à l'écran
    expect(screen.getByText('Au nom de Awa Ngo')).toBeInTheDocument();
    expect(screen.queryByLabelText('Mot de passe')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Être rappelé' }));
    await screen.findByText(/C'est noté/);
    expect(calls.find((c) => c.url.endsWith('/leads'))!.body).toEqual({ phone: '+237699123456', source: 'site_inscription', name: 'Awa Ngo' });
  });

  it('le mock respecte le contrat : countries porte signup_open, register fermé répond 422 SIGNUP-CLOSED avant toute validation', async () => {
    setTransport(mockTransport);
    expect((await signupApi.countries()).signup_open).toBe(true);
    setMockSignupOpen(false);
    expect((await signupApi.countries()).signup_open).toBe(false);
    // corps volontairement invalide : la reponse est la meme (aucune enumeration)
    await expect(signupApi.register({} as never)).rejects.toMatchObject({ status: 422, code: 'BUSINESS_RULE', details: { rule: 'SIGNUP-CLOSED' } });
  });
});
