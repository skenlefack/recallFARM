import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setTransport } from '../../api/client';
import { mockTransport } from '../../mocks/server';
import { renderApp } from '../../test/utils';
import Home from './Home';

afterEach(() => setTransport(null));

describe('Home pricing', () => {
  it('loads prices from /plans and toggles monthly / yearly', async () => {
    setTransport(mockTransport);
    renderApp(<Home />);
    const pricing = screen.getByRole('region', { name: /des tarifs/i });
    const pro = () => within(pricing).getByRole('heading', { name: 'Pro' }).closest('article')!;
    await waitFor(() => expect(within(pro()).getByText(/2.500/)).toBeInTheDocument());
    await userEvent.click(within(pricing).getByRole('button', { name: /annuel/i }));
    expect(within(pricing).getByRole('button', { name: /annuel/i })).toHaveAttribute('aria-pressed', 'true');
    expect(within(pro()).getByText(/25.000/)).toBeInTheDocument();
    // la devise vient de /plans et est mise en forme par Intl : « 25 000 FCFA » puis « / an »
    expect(within(pricing).getAllByText(/\/ an/).length).toBeGreaterThan(0);
    expect(within(pro()).getByText(/25.000.FCFA/)).toBeInTheDocument();
  });

  it("n'invente ni tarif ni devise quand l'API est injoignable", async () => {
    setTransport(async () => {
      throw new TypeError('offline');
    });
    renderApp(<Home />);
    const pricing = screen.getByRole('region', { name: /des tarifs/i });
    await waitFor(() => expect(within(pricing).getAllByText('Tarif indisponible pour le moment').length).toBe(2), { timeout: 4000 });
    expect(pricing.textContent).not.toMatch(/FCFA|XAF|\d{3}/);
  });
});

describe('Carte d’essai (WEB-01)', () => {
  const plansBody = (trial: unknown, duration = 5) => ({
    country: 'CM',
    currency: 'XAF',
    data: [
      { code: 'pro', name: 'Pro', features: [], quotas: {}, price: { monthly: { amount_minor: 2500, currency: 'XAF' }, yearly: { amount_minor: 25000, currency: 'XAF' } } },
      { code: 'structure', name: 'Structure', features: [], quotas: {}, price: null },
    ],
    next_cursor: null,
    trial: trial === 'offer' ? { code: 't', plan: 'pro', duration_days: duration, features: [], quotas: { sms_per_month: 12, farms: 1 } } : trial,
  });
  const serve = (body: unknown) => setTransport(async () => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));

  it('affiche durée, quotas et prix lus de GET /plans, et mène à /inscription', async () => {
    serve(plansBody('offer', 7));
    renderApp(<Home />);
    expect(await screen.findByRole('heading', { name: 'Essai gratuit 7 jours' })).toBeInTheDocument();
    const card = screen.getByRole('heading', { name: 'Essai gratuit 7 jours' }).closest('article')!;
    expect(card).toHaveTextContent(/Gratuit pendant 7 jours, puis 2.500.FCFA par mois/);
    expect(card).toHaveTextContent('12 SMS de rappel pendant l’essai');
    expect(card).toHaveTextContent('1 exploitation');
    expect(card).toHaveTextContent('Sans carte, sans engagement');
    expect(within(card).getByRole('link', { name: 'Créer mon compte' })).toHaveAttribute('href', '/inscription');
  });

  it('un quota sans libellé connu n’est pas affiché ; un libellé existant garde sa valeur', async () => {
    serve({ ...plansBody('offer'), trial: { code: 't', plan: 'pro', duration_days: 5, features: [], quotas: { sms_per_month: 12, inconnu_xyz: 9, cameras: 2 } } });
    renderApp(<Home />);
    const card = (await screen.findByRole('heading', { name: 'Essai gratuit 5 jours' })).closest('article')!;
    expect(card).toHaveTextContent('2 caméras pendant l’essai');
    expect(card).toHaveTextContent('12 SMS');
    expect(card.textContent).not.toMatch(/inconnu|\b9\b/);
  });

  it('la durée suit la réponse : aucune durée ni prix en dur', async () => {
    serve(plansBody('offer', 3));
    renderApp(<Home />);
    expect(await screen.findByRole('heading', { name: 'Essai gratuit 3 jours' })).toBeInTheDocument();
    expect(screen.queryByText(/Essai gratuit 5 jours/)).toBeNull();
  });

  it("sans objet trial dans le pack : pas de carte d'essai, les CTA mènent quand même à l'inscription", async () => {
    serve(plansBody(null));
    renderApp(<Home />);
    const pricing = screen.getByRole('region', { name: /des tarifs/i });
    await waitFor(() => expect(within(within(pricing).getByRole('heading', { name: 'Pro' }).closest('article')!).getByText(/2.500/)).toBeInTheDocument());
    expect(screen.queryByRole('heading', { name: /Essai gratuit/ })).toBeNull();
    expect(screen.getAllByRole('link', { name: /Commencer gratuitement|Essayer gratuitement/ })[0]).toHaveAttribute('href', '/inscription');
  });

  it('API injoignable : pas de carte inventée', async () => {
    setTransport(async () => {
      throw new TypeError('offline');
    });
    renderApp(<Home />);
    await waitFor(() => expect(screen.getAllByText('Tarif indisponible pour le moment').length).toBe(2), { timeout: 4000 });
    expect(screen.queryByRole('heading', { name: /Essai gratuit/ })).toBeNull();
  });

  it('Pro mène à /inscription?formule=pro ; Structure garde le formulaire « Être rappelé »', async () => {
    serve(plansBody('offer'));
    renderApp(<Home />);
    const pricing = screen.getByRole('region', { name: /des tarifs/i });
    expect(within(pricing).getByRole('link', { name: 'Choisir Pro' })).toHaveAttribute('href', '/inscription?formule=pro');
    expect(within(pricing).getByRole('link', { name: 'Être rappelé' })).toHaveAttribute('href', '#demarrer');
    expect(screen.getByRole('form', { name: 'Être rappelé' })).toBeInTheDocument();
  });

  it('le texte de la page ne contient ni durée ni prix de l’essai écrits en dur', () => {
    const src = readFileSync(resolve(__dirname, 'TrialCard.tsx'), 'utf8') + readFileSync(resolve(__dirname, 'Home.tsx'), 'utf8');
    expect(src).not.toMatch(/(5|7|14|30) jours|FCFA|XAF/);
  });
});

describe('Être rappelé form', () => {
  it('validates the phone then posts the lead', async () => {
    setTransport(mockTransport);
    renderApp(<Home />);
    const form = screen.getByRole('form', { name: 'Être rappelé' });
    const input = within(form).getByLabelText('Numéro de téléphone');
    await userEvent.type(input, '12');
    await userEvent.click(within(form).getByRole('button', { name: 'Être rappelé' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent(/numéro complet/i);
    await userEvent.clear(input);
    await userEvent.type(input, '6 99 12 34 56');
    await userEvent.click(within(form).getByRole('button', { name: 'Être rappelé' }));
    expect(await screen.findByText(/C'est noté/)).toBeInTheDocument();
    expect(screen.getByText(/dans les meilleurs délais/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/24 h/);
  });
});
