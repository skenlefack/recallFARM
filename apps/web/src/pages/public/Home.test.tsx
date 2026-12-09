import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setTransport } from '../../api/client';
import { mockTransport } from '../../mocks/server';
import { setLocale } from '../../lib/i18n';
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
    expect(src).not.toMatch(/(5|7|14|30) jours|FCFA|XAF|'CM'/);
  });

  it('GET /plans est appelé sans code pays : le pays est celui du déploiement, choisi par le serveur', async () => {
    const urls: string[] = [];
    setTransport(async (method, url, init) => {
      urls.push(url);
      return mockTransport(method, url, init);
    });
    renderApp(<Home />);
    await waitFor(() => expect(urls.some((u) => u.includes('/plans'))).toBe(true));
    expect(urls.filter((u) => u.includes('/plans')).every((u) => !u.includes('country'))).toBe(true);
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
    await userEvent.type(input, '+237 6 99 12 34 56');
    await userEvent.click(within(form).getByRole('button', { name: 'Être rappelé' }));
    expect(await screen.findByText(/C'est noté/)).toBeInTheDocument();
    expect(screen.getByText(/dans les meilleurs délais/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/24 h/);
  });
});

describe('Être rappelé : aucun pays supposé', () => {
  const posted: unknown[] = [];
  async function send(raw: string) {
    posted.length = 0;
    setTransport(async (m, u, i) => {
      if (m === 'POST' && u.endsWith('/leads')) {
        posted.push(JSON.parse(String(i.body)));
        return new Response('{}', { status: 201 });
      }
      return mockTransport(m, u, i);
    });
    renderApp(<Home />);
    const form = screen.getByRole('form', { name: 'Être rappelé' });
    await userEvent.type(within(form).getByLabelText('Numéro de téléphone'), raw);
    await userEvent.click(within(form).getByRole('button', { name: 'Être rappelé' }));
    return form;
  }

  it.each([
    ['numéro sénégalais avec +', '+221 77 123 45 67', '+221771234567'],
    ['numéro camerounais avec +', '+237 6 99 12 34 56', '+237699123456'],
    ['numéro avec 00', '00 33 6 12 34 56 78', '+33612345678'],
  ])('%s : envoyé tel quel en E.164', async (_n, raw, e164) => {
    await send(raw);
    expect(await screen.findByText(/C'est noté/)).toBeInTheDocument();
    expect(posted).toEqual([{ phone: e164, source: 'site_public' }]);
  });

  it.each(['771234567', '699123456', '0771234567'])('%s (sans indicatif) : refusé, aucun pays n’est ajouté, rien n’est envoyé', async (raw) => {
    const form = await send(raw);
    expect(await within(form).findByRole('alert')).toHaveTextContent('Saisissez le numéro complet, précédé de + et de l’indicatif de votre pays.');
    expect(posted).toEqual([]);
  });

  it('message d’erreur et exemple en anglais par clés, sans indicatif de pays', async () => {
    setLocale('en');
    try {
      const form = await send('771234567');
      expect(await within(form).findByRole('alert')).toHaveTextContent('Enter the full number, preceded by + and your country code.');
      expect(within(form).getByLabelText('Numéro de téléphone')).toHaveAttribute('placeholder', '+ country code, then the number');
    } finally {
      setLocale('fr');
    }
  });

  it('le source du code ne cite plus d’indicatif de pays', () => {
    const src = readFileSync(resolve(__dirname, 'Home.tsx'), 'utf8');
    expect(src).not.toMatch(/\+237|\+221/);
  });
});
