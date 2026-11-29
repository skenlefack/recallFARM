import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { setTransport } from '../../api/client';
import { mockTransport, sampleCertificatePayload } from '../../mocks/server';
import { renderApp } from '../../test/utils';
import { expectNoSeriousViolations } from '../../test/a11y';
import NotFound from './NotFound';
import Verify, { extractPayload } from './Verify';

// ecrans entiers + axe-core : lents sous la mesure de couverture (v8) ; timeout releve pour CE fichier seulement
vi.setConfig({ testTimeout: 15_000 });

afterEach(() => setTransport(null));

const page = (route: string) =>
  renderApp(
    <Routes>
      <Route path="/verifier" element={<Verify />} />
      <Route path="*" element={<NotFound />} />
    </Routes>,
    route,
  );

describe('extractPayload', () => {
  it('garde un contenu brut tel quel', () => {
    expect(extractPayload('  abc.def  ')).toBe('abc.def');
  });
  it('extrait le parametre payload d’un lien complet copie du QR', () => {
    expect(extractPayload('https://recallfarm.example/verifier?payload=abc.def')).toBe('abc.def');
  });
  it('un lien sans payload est renvoye tel quel', () => {
    expect(extractPayload('https://recallfarm.example/verifier')).toBe('https://recallfarm.example/verifier');
  });
});

describe('Verifier un certificat', () => {
  it('bouton inactif tant que le champ est vide, titre et libelle accessibles', async () => {
    setTransport(mockTransport);
    const { container } = page('/verifier');
    expect(screen.getByRole('heading', { level: 1, name: 'Vérifier un certificat de vaccination' })).toBeInTheDocument();
    expect(screen.getByLabelText('Contenu du QR code')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Vérifier' })).toBeDisabled();
    await expectNoSeriousViolations(container);
  });

  it('certificat valide : verdict et details de la vaccination', async () => {
    setTransport(mockTransport);
    page('/verifier');
    await userEvent.click(screen.getByLabelText('Contenu du QR code'));
    await userEvent.paste(`https://x.example/verifier?payload=${sampleCertificatePayload()}`);
    await userEvent.click(screen.getByRole('button', { name: 'Vérifier' }));
    expect(await screen.findByRole('heading', { name: 'Certificat valide' })).toBeInTheDocument();
    expect(screen.getByText(/Rex/)).toBeInTheDocument();
    expect(screen.getByText('Valable jusqu\'au')).toBeInTheDocument();
  });

  it('signature qui ne correspond pas : verdict negatif avec la raison', async () => {
    setTransport(mockTransport);
    const [b64] = sampleCertificatePayload().split('.');
    page(`/verifier?payload=${b64}.fausse-signature`);
    expect(await screen.findByRole('heading', { name: 'Certificat non valide' })).toBeInTheDocument();
    expect(screen.getByText(/Ce certificat ne peut pas être accepté/)).toBeInTheDocument();
  });

  it('contenu illisible : alerte claire, sans jargon', async () => {
    setTransport(mockTransport);
    page('/verifier?payload=nimportequoi');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Contenu illisible');
    expect(alert).toHaveTextContent(/n'est pas un certificat RecallFarm/);
  });

  it('API injoignable : « Verification impossible » avec le message reseau', async () => {
    setTransport(async () => {
      throw new TypeError('offline');
    });
    page('/verifier?payload=abc.def');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Vérification impossible');
    expect(alert).toHaveTextContent(/Connexion impossible/);
  });

  it('le bouton d’exemple n’existe pas hors mode demonstration', () => {
    setTransport(mockTransport);
    page('/verifier');
    expect(screen.queryByRole('button', { name: /exemple/ })).not.toBeInTheDocument();
  });
});

describe('Page introuvable', () => {
  it('propose le retour a l’accueil et l’espace d’administration', async () => {
    const { container } = page('/une/page/inconnue');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent("Cette page s'est égarée du troupeau.");
    expect(screen.getByRole('link', { name: "Retour à l'accueil" })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: "Espace d'administration" })).toHaveAttribute('href', '/admin');
    await expectNoSeriousViolations(container);
  });
});
