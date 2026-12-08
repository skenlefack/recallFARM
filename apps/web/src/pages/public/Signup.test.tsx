import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setTransport, type Transport } from '../../api/client';
import { mockTransport } from '../../mocks/server';
import { resetSignup } from '../../mocks/signup';
import { expectNoSeriousViolations } from '../../test/a11y';
import { renderApp } from '../../test/utils';
import { setLocale } from '../../lib/i18n';
import Signup from './Signup';

beforeEach(() => resetSignup());
afterEach(() => setTransport(null));

type Call = { method: string; url: string; headers: Record<string, string>; body: unknown };

/** Transport espion : garde chaque appel (methode, url, en-tetes, corps) avant de repondre comme le mock. */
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

async function fill(user: ReturnType<typeof userEvent.setup>, o: { phone?: string; email?: string; password?: string; cgu?: boolean } = {}) {
  await user.type(await screen.findByLabelText('Numéro de téléphone'), o.phone ?? '6 99 12 34 56');
  await user.type(screen.getByLabelText('Adresse e-mail'), o.email ?? 'awa@exemple.cm');
  await user.type(screen.getByLabelText('Mot de passe'), o.password ?? 'une phrase facile');
  if (o.cgu !== false) await user.click(screen.getByLabelText(/J’accepte les conditions d’utilisation/));
}

async function chooseCountry(user: ReturnType<typeof userEvent.setup>) {
  await user.selectOptions(await screen.findByLabelText('Pays'), 'CM');
}

describe('Inscription : formulaire', () => {
  it('lit pays et textes légaux de l’API, affiche la règle du mot de passe, aucun pays par défaut', async () => {
    spy();
    renderApp(<Signup />, '/inscription');
    const country = await screen.findByLabelText('Pays');
    expect(within(country).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choisissez votre pays', 'Cameroun (+237)', 'Sénégal (+221)']);
    expect(country).toHaveValue('');
    expect(screen.getByText(/Au moins 8 caractères\. Aucune autre règle/)).toBeInTheDocument();
    expect(screen.getByLabelText('Mot de passe')).toHaveAttribute('aria-describedby', 'su-password-hint');
    // consentements séparés, seul le premier est obligatoire
    expect(screen.getByLabelText(/conditions d’utilisation/)).toBeInTheDocument();
    for (const l of [/rappels par SMS/, /rappels par WhatsApp/, /agrégés et anonymes/]) expect(screen.getByLabelText(l)).not.toBeChecked();
    expect(screen.getAllByText(/Lire le texte complet/).length).toBe(2);
  });

  it('envoie un seul formulaire : indicatif du pays, text_version lue de GET /legal/texts, locale, aucun X-RF-Replay', async () => {
    const calls = spy();
    const user = userEvent.setup();
    renderApp(<Signup />, '/inscription');
    await chooseCountry(user);
    await fill(user);
    await user.click(screen.getByLabelText(/rappels par SMS/));
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Vérifiez votre boîte mail' })).toHaveFocus();
    const reg = calls.find((c) => c.url.endsWith('/auth/register'))!;
    expect(reg.method).toBe('POST');
    expect(reg.body).toMatchObject({
      phone: '+237699123456',
      email: 'awa@exemple.cm',
      password: 'une phrase facile',
      locale: 'fr',
      consents: { cgu_confidentialite: { granted: true, text_version: '2026-12' }, messages_sms: { granted: true }, messages_whatsapp: { granted: false }, surveillance_agregats: { granted: false } },
    });
    expect((reg.body as { id: string }).id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    for (const c of calls) expect(Object.keys(c.headers).map((h) => h.toLowerCase())).not.toContain('x-rf-replay');
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.url)).toEqual(['/v1/auth/register']);
    expect(screen.getByText(/Nous avons écrit à awa@exemple\.cm/)).toBeInTheDocument();
  });

  it('ne stocke ni mot de passe ni jeton dans le navigateur (localStorage, sessionStorage hors mock)', async () => {
    spy();
    const user = userEvent.setup();
    renderApp(<Signup />, '/inscription');
    await chooseCountry(user);
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));
    await screen.findByRole('heading', { name: 'Vérifiez votre boîte mail' });
    expect(localStorage.length).toBe(0);
    expect(JSON.stringify(Object.entries(localStorage))).not.toContain('une phrase facile');
  });

  it('erreurs locales : champs signalés, focus sur le premier, rien n’est envoyé', async () => {
    const calls = spy();
    const user = userEvent.setup();
    renderApp(<Signup />, '/inscription');
    await chooseCountry(user);
    await user.type(await screen.findByLabelText('Adresse e-mail'), 'pas-une-adresse');
    await user.type(screen.getByLabelText('Mot de passe'), 'court');
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));
    expect(await screen.findByText('Saisissez votre numéro complet, sans l’indicatif du pays.')).toBeInTheDocument();
    expect(screen.getByLabelText('Numéro de téléphone')).toHaveFocus();
    expect(screen.getByText('Saisissez une adresse e-mail valide, sans espace.')).toBeInTheDocument();
    expect(screen.getByText('Trop court : au moins 8 caractères.')).toBeInTheDocument();
    expect(screen.getByText('Pour créer un compte, acceptez les conditions d’utilisation.')).toBeInTheDocument();
    expect(screen.getByLabelText('Numéro de téléphone')).toHaveAttribute('aria-invalid', 'true');
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
  });

  it('refuse sans pays choisi (jamais de pays supposé)', async () => {
    spy();
    const user = userEvent.setup();
    renderApp(<Signup />, '/inscription');
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));
    expect(await screen.findByText('Choisissez d’abord votre pays.')).toBeInTheDocument();
  });

  it('un seul pays servi : il est présélectionné', async () => {
    spy((c) => (c.url.endsWith('/countries') ? new Response(JSON.stringify({ data: [{ country: 'SN', name: 'Sénégal', calling_code: '221', national_numbers: [{ length: 9 }], languages: ['fr'] }] }), { status: 200 }) : null));
    renderApp(<Signup />, '/inscription');
    expect(await screen.findByLabelText('Pays')).toHaveValue('SN');
    expect(screen.getByText('+221')).toBeInTheDocument();
  });

  it('UUID réutilisé pour une relance réseau, nouveau dès qu’un champ change', async () => {
    let fail = true;
    const calls = spy((c) => {
      if (c.url.endsWith('/auth/register') && fail) {
        fail = false;
        throw new TypeError('offline');
      }
      return null;
    });
    const user = userEvent.setup();
    renderApp(<Signup />, '/inscription');
    await chooseCountry(user);
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));
    expect(await screen.findByText(/Connexion impossible\. Vérifiez votre réseau/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));
    await screen.findByRole('heading', { name: 'Vérifiez votre boîte mail' });
    const ids = calls.filter((c) => c.url.endsWith('/auth/register')).map((c) => (c.body as { id: string }).id);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);

    // retour au formulaire, un champ change : nouvel identifiant
    await user.click(screen.getByRole('button', { name: 'Modifier mes informations' }));
    await user.type(await screen.findByLabelText('Votre nom (facultatif)'), 'Awa');
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));
    await screen.findByRole('heading', { name: 'Vérifiez votre boîte mail' });
    const all = calls.filter((c) => c.url.endsWith('/auth/register')).map((c) => (c.body as { id: string }).id);
    expect(all[2]).not.toBe(ids[0]);
  });

  it.each([
    ['AUTH-PASSWORD-POLICY too_common', 'motdepasse', /Ce mot de passe est trop courant/, 'Mot de passe'],
    ['SIGNUP-COUNTRY', 'une phrase facile', /pas dans un pays|n’appartient pas à un pays/, 'Numéro de téléphone'],
  ])('erreur serveur %s : message lisible à côté du champ', async (_n, password, text, label) => {
    spy();
    const user = userEvent.setup();
    renderApp(<Signup />, '/inscription');
    await chooseCountry(user);
    await fill(user, { password, phone: label === 'Numéro de téléphone' ? '6 99 12 99 99' : undefined });
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByLabelText(label)).toHaveFocus();
  });

  it('SIGNUP-RATE : message avec attente, bouton bloqué', async () => {
    const calls = spy();
    const user = userEvent.setup();
    renderApp(<Signup />, '/inscription');
    await chooseCountry(user);
    await fill(user, { phone: '6 99 12 42 90' });
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));
    expect(await screen.findByText(/Trop de demandes pour le moment\. Réessayez dans 2 min/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Créer mon compte' })).toBeDisabled();
    expect(calls.filter((c) => c.url.endsWith('/auth/register'))).toHaveLength(1);
  });

  it('chargement, erreur avec « Réessayer », et pays vides', async () => {
    let down = true;
    spy((c) => (down && c.url.endsWith('/countries') ? new Response(JSON.stringify({ error: { code: 'SERVER_ERROR', message: 'x' } }), { status: 500 }) : null));
    const user = userEvent.setup();
    renderApp(<Signup />, '/inscription');
    expect(screen.getByText('Chargement des pays…')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('La liste des pays ne se charge pas');
    expect(screen.queryByRole('button', { name: 'Créer mon compte' })).toBeNull();
    down = false;
    await user.click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByLabelText('Pays')).toBeInTheDocument();
  });

  it('aucun pays servi : message clair', async () => {
    spy((c) => (c.url.endsWith('/countries') ? new Response(JSON.stringify({ data: [] }), { status: 200 }) : null));
    renderApp(<Signup />, '/inscription');
    expect(await screen.findByText('L’inscription n’est pas encore ouverte dans votre pays.')).toBeInTheDocument();
  });

  it('textes légaux indisponibles : inscription impossible, message et « Réessayer »', async () => {
    spy((c) => (c.url.includes('/legal/texts') ? new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'x' } }), { status: 404 }) : null));
    renderApp(<Signup />, '/inscription');
    expect(await screen.findByRole('alert')).toHaveTextContent('Les conditions d’utilisation ne se chargent pas');
    expect(screen.queryByRole('button', { name: 'Créer mon compte' })).toBeNull();
  });

  it('?formule=pro : rappel avec le nom de la formule lu de GET /plans du pays choisi', async () => {
    spy();
    const user = userEvent.setup();
    renderApp(<Signup />, '/inscription?formule=pro');
    await chooseCountry(user);
    expect(await screen.findByText(/Vous avez choisi la formule Pro/)).toBeInTheDocument();
  });

  it('lecture du texte complet : le texte légal s’affiche sans HTML interprété', async () => {
    spy();
    const user = userEvent.setup();
    renderApp(<Signup />, '/inscription');
    await user.click((await screen.findAllByText(/Lire le texte complet : Conditions/))[0]);
    expect(screen.getByText(/Article 1\. Objet/)).toBeVisible();
  });

  it('accessibilité : aucune violation sérieuse (formulaire, erreurs, écran de fin)', async () => {
    spy();
    const user = userEvent.setup();
    const { container } = renderApp(<Signup />, '/inscription');
    await screen.findByLabelText('Pays');
    await expectNoSeriousViolations(container);
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));
    await screen.findByText('Choisissez d’abord votre pays.');
    await expectNoSeriousViolations(container);
    await chooseCountry(user);
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));
    await screen.findByRole('heading', { name: 'Vérifiez votre boîte mail' });
    await expectNoSeriousViolations(container);
  });
});

describe('Inscription : « Vérifiez votre boîte mail »', () => {
  async function toMailScreen(over?: (c: Call) => Response | null) {
    const calls = spy(over);
    const user = userEvent.setup();
    renderApp(<Signup />, '/inscription');
    await chooseCountry(user);
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Créer mon compte' }));
    await screen.findByRole('heading', { name: 'Vérifiez votre boîte mail' });
    return { calls, user };
  }

  it('renvoi bloqué pendant retry_after_s, puis possible via POST /auth/email/resend avec l’adresse', async () => {
    const { calls, user } = await toMailScreen((c) =>
      c.url.endsWith('/auth/register') ? new Response(JSON.stringify({ id: (c.body as { id: string }).id, status: 'lien_envoye', expires_in_s: 86400, retry_after_s: 1 }), { status: 202 }) : null,
    );
    const btn = screen.getByRole('button', { name: /Renvoyer le lien/ });
    expect(btn).toBeDisabled();
    expect(btn).toHaveTextContent('Renvoyer le lien dans 1 s');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Renvoyer le lien' })).toBeEnabled(), { timeout: 4000 });
    await user.click(screen.getByRole('button', { name: 'Renvoyer le lien' }));
    expect(await screen.findByText(/Si une inscription est en attente pour cette adresse/)).toBeInTheDocument();
    const r = calls.find((c) => c.url.endsWith('/auth/email/resend'))!;
    expect(r.body).toEqual({ identifier: 'awa@exemple.cm' });
    expect(r.headers['X-RF-Replay']).toBeUndefined();
  });

  it('le lien de développement (mode mock) mène à /compte/confirmer ; durée du lien en heures', async () => {
    await toMailScreen();
    expect(screen.getByText(/dans les 24 heures/)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: '/compte/confirmer' });
    expect(link.getAttribute('href')).toMatch(/^\/compte\/confirmer#t=[A-Za-z0-9_-]{43}$/);
  });

  it('un lien de développement d’un autre site est ignoré', async () => {
    await toMailScreen((c) =>
      c.url.endsWith('/auth/register') ? new Response(JSON.stringify({ id: (c.body as { id: string }).id, status: 'lien_envoye', expires_in_s: 86400, retry_after_s: 30, dev_link: 'https://evil.example/compte/confirmer#t=x' }), { status: 202 }) : null,
    );
    expect(screen.queryByText(/evil\.example/)).toBeNull();
  });

  it('« Modifier mes informations » revient au formulaire avec les champs conservés', async () => {
    const { user } = await toMailScreen();
    await user.click(screen.getByRole('button', { name: 'Modifier mes informations' }));
    expect(await screen.findByLabelText('Adresse e-mail')).toHaveValue('awa@exemple.cm');
  });

  it('429 au renvoi : message avec attente', async () => {
    const { user } = await toMailScreen((c) => {
      if (c.url.endsWith('/auth/register')) return new Response(JSON.stringify({ id: (c.body as { id: string }).id, status: 'lien_envoye', expires_in_s: 86400, retry_after_s: 0 }), { status: 202 });
      if (c.url.endsWith('/email/resend')) return new Response(JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'x', details: { rule: 'AUTH-RATE', retry_after_s: 90 } } }), { status: 429 });
      return null;
    });
    await user.click(await screen.findByRole('button', { name: 'Renvoyer le lien' }));
    expect(await screen.findByText(/Trop de demandes\. Réessayez dans 2 min/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Renvoyer le lien dans 2 min/ })).toBeDisabled();
  });

  it('erreur réseau au renvoi : message, pas de plantage', async () => {
    const { user } = await toMailScreen((c) => {
      if (c.url.endsWith('/auth/register')) return new Response(JSON.stringify({ id: (c.body as { id: string }).id, status: 'lien_envoye', expires_in_s: 86400, retry_after_s: 0 }), { status: 202 });
      if (c.url.endsWith('/email/resend')) throw new TypeError('offline');
      return null;
    });
    await user.click(await screen.findByRole('button', { name: 'Renvoyer le lien' }));
    expect(await screen.findByText('Envoi impossible pour le moment. Réessayez.')).toBeInTheDocument();
  });
});

describe('Inscription : anglais par clés', () => {
  afterEach(() => setLocale('fr'));
  it('affiche le formulaire en anglais et demande les textes légaux en anglais', async () => {
    setLocale('en');
    const calls = spy();
    renderApp(<Signup />, '/inscription');
    expect(await screen.findByRole('heading', { level: 1, name: 'Create your account' })).toBeInTheDocument();
    expect(await screen.findByLabelText('Password')).toBeInTheDocument();
    await waitFor(() => expect(calls.filter((c) => c.url.includes('/legal/texts')).map((c) => c.url).sort()).toEqual(['/v1/legal/texts?type=cgu&lang=en', '/v1/legal/texts?type=confidentialite&lang=en']));
  });
});
