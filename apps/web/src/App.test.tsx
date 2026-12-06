import { afterEach, describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { setTransport } from './api/client';
import { mockTransport } from './mocks/server';
import { session } from './api/session';
import { renderApp } from './test/utils';
import App from './App';

afterEach(() => {
  setTransport(null);
  session.clear();
});

describe('Routage de l’application', () => {
  it('une adresse inconnue charge la page « introuvable » (chunk paresseux)', async () => {
    setTransport(mockTransport);
    renderApp(<App />, '/nimporte/quoi');
    expect(await screen.findByRole('heading', { level: 1, name: "Cette page s'est égarée du troupeau." })).toBeInTheDocument();
  });

  it('/verifier charge la verification de certificat', async () => {
    setTransport(mockTransport);
    renderApp(<App />, '/verifier');
    expect(await screen.findByRole('heading', { level: 1, name: 'Vérifier un certificat de vaccination' })).toBeInTheDocument();
  });

  it('/compte/nouveau-mot-de-passe est une page publique (hors console) ; /admin/mot-de-passe-oublie aussi, sans session', async () => {
    setTransport(mockTransport);
    const a = renderApp(<App />, '/compte/nouveau-mot-de-passe');
    expect(await screen.findByRole('heading', { name: 'Ce lien n’est plus valable' }, { timeout: 5000 })).toBeInTheDocument();
    a.unmount();
    renderApp(<App />, '/admin/mot-de-passe-oublie');
    expect(await screen.findByRole('heading', { name: 'Mot de passe oublié' }, { timeout: 5000 })).toBeInTheDocument();
  });

  it('/admin sans session renvoie vers la connexion', async () => {
    setTransport(mockTransport);
    renderApp(<App />, '/admin/rappels');
    expect(await screen.findByLabelText('Téléphone ou e-mail', {}, { timeout: 5000 })).toBeInTheDocument();
  });

  it('l’accueil public s’affiche sans charger l’administration', () => {
    setTransport(mockTransport);
    renderApp(<App />, '/');
    expect(screen.getByRole('region', { name: /des tarifs/i })).toBeInTheDocument();
  });
});
