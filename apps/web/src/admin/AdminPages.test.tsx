import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { setTransport } from '../api/client';
import { mockTransport } from '../mocks/server';
import { failingTransport, login, logout, openAdmin as open } from './testkit';
import { expectNoSeriousViolations } from '../test/a11y';

// ecrans entiers + axe-core : lents sous la mesure de couverture (v8) ; timeout releve pour CE fichier seulement
vi.setConfig({ testTimeout: 15_000 });

afterEach(logout);

describe('Console : redirection et navigation', () => {
  it('sans session, renvoie vers la connexion en gardant la page demandee', async () => {
    setTransport(mockTransport);
    open('/admin/rappels');
    expect(await screen.findByLabelText('Numéro de téléphone')).toBeInTheDocument();
  });

  it('adresse inconnue : ecran « introuvable » avec retour au tableau de bord', async () => {
    login();
    open('/admin/nimporte-quoi');
    expect(await screen.findByText('Écran introuvable')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Retour au tableau de bord' })).toHaveAttribute('href', '/admin');
  });
});

describe('Console : tableau de bord', () => {
  it('affiche les cartes de donnees apres chargement, sans violation d\'accessibilite serieuse', async () => {
    login();
    const { container } = open('/admin');
    expect(await screen.findByText("À traiter aujourd'hui", {}, { timeout: 4000 })).toBeInTheDocument();
    await expectNoSeriousViolations(container);
  });

  it('erreur serveur : message et bouton Reessayer', async () => {
    login();
    setTransport(failingTransport);
    open('/admin');
    const retry = await screen.findAllByRole('button', { name: /Réessayer/ }, { timeout: 4000 });
    expect(retry.length).toBeGreaterThan(0);
  });
});
