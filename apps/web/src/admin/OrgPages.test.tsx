import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setTransport } from '../api/client';
import { failingTransport, login, logout, openAdmin } from './testkit';
import { expectNoSeriousViolations } from '../test/a11y';

// ecrans entiers + axe-core : lents sous la mesure de couverture (v8) ; timeout releve pour CE fichier seulement
vi.setConfig({ testTimeout: 15_000 });

const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;
afterEach(() => {
  logout();
  vi.restoreAllMocks();
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
});

const CSV_OK = 'name,phone,farm_name,region,speculations\nAda,+237670000001,Ferme Ada,Centre,volaille\n';

describe('Rappels', () => {
  it('liste les rappels a traiter, confirme un rappel et annonce le resultat', async () => {
    login();
    const { container } = openAdmin('/admin/rappels');
    const btns = await screen.findAllByRole('button', { name: /^Confirmer le rappel/ });
    await expectNoSeriousViolations(container);
    await userEvent.click(btns[0]);
    expect(await screen.findByText(/confirmé pour/)).toBeInTheDocument();
  });

  it('reporter : raccourci +7 jours puis validation', async () => {
    login();
    openAdmin('/admin/rappels');
    const rep = (await screen.findAllByRole('button', { name: /^Reporter le rappel/ }))[0];
    await userEvent.click(rep);
    const dlg = await screen.findByRole('dialog', { name: 'Reporter le rappel' });
    const plus7 = within(dlg).getByRole('button', { name: '+7 jours' });
    await userEvent.click(plus7);
    expect(plus7).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Reporter' }));
    expect(await screen.findByText(/Rappel reporté au/)).toBeInTheDocument();
  });

  it('filtre Confirmes : le bouton est marque comme actif', async () => {
    login();
    openAdmin('/admin/rappels');
    await screen.findAllByRole('button', { name: /^Confirmer le rappel/ });
    await userEvent.click(screen.getByRole('button', { name: 'Confirmés' }));
    expect(await screen.findByRole('button', { name: 'Confirmés', pressed: true })).toBeInTheDocument();
    // d'abord la preuve que des rappels confirmes sont affiches, puis qu'ils n'ont plus d'action
    expect((await screen.findAllByText('Confirmé')).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryAllByRole('button', { name: /^Confirmer le rappel/ })).toHaveLength(0));
  });

  it('erreur serveur : Reessayer', async () => {
    login();
    setTransport(failingTransport);
    openAdmin('/admin/rappels');
    expect(await screen.findByRole('button', { name: /Réessayer/ })).toBeInTheDocument();
  });

  it('compte sans organisation : message clair', async () => {
    login('u-jeanmarc');
    openAdmin('/admin/rappels');
    expect(await screen.findByText('Aucune organisation')).toBeInTheDocument();
  });
});

describe('Exploitations', () => {
  it('recherche : etat « aucun resultat » avec effacement', async () => {
    login();
    const { container } = openAdmin('/admin/exploitations');
    expect(await screen.findByText(/Ferme Biyong/)).toBeInTheDocument();
    await expectNoSeriousViolations(container);
    await userEvent.type(screen.getByLabelText('Rechercher une exploitation'), 'zzzzqq');
    expect(await screen.findByText('Aucune exploitation ne correspond', {}, { timeout: 3000 })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Effacer la recherche' }));
    expect(await screen.findByText(/Ferme Biyong/)).toBeInTheDocument();
  });

  it('erreur serveur : Reessayer', async () => {
    login();
    setTransport(failingTransport);
    openAdmin('/admin/exploitations');
    expect(await screen.findByRole('button', { name: /Réessayer/ })).toBeInTheDocument();
  });

  it('detail : fil d’Ariane et rappels ouverts', async () => {
    login();
    openAdmin('/admin/exploitations/f-biyong');
    expect(await screen.findByRole('navigation', { name: /Fil d/ })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: /Biyong/ })).toBeInTheDocument();
    expect(await screen.findByText('Rappels ouverts')).toBeInTheDocument();
  });

  it('detail : identifiant inconnu = « introuvable » avec retour', async () => {
    login();
    openAdmin('/admin/exploitations/inconnue');
    expect(await screen.findByText('Exploitation introuvable')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Retour à la liste' })).toHaveAttribute('href', '/admin/exploitations');
  });

  it('detail : erreur serveur autre que 404', async () => {
    login();
    setTransport(failingTransport);
    openAdmin('/admin/exploitations/f-biyong');
    expect(await screen.findByRole('button', { name: /Réessayer/ })).toBeInTheDocument();
  });
});

describe('Exports et imports', () => {
  it('import CSV : lignes en erreur signalees, puis import des lignes valides', async () => {
    login();
    openAdmin('/admin/exports');
    const csv = `${CSV_OK}Bad,12345,,,\n`;
    const input = await screen.findByLabelText('Choisir un fichier');
    await userEvent.upload(input, new File([csv], 'eleveurs.csv', { type: 'text/csv' }));
    expect(await screen.findByText('1 ligne en erreur')).toBeInTheDocument();
    expect(screen.getByText(/Les lignes en erreur seront ignorées/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^Importer \d+ éleveur/ }));
    expect(await screen.findByText('Import terminé.')).toBeInTheDocument();
  });

  it('import : « Changer de fichier » revient a la zone de depot', async () => {
    login();
    openAdmin('/admin/exports');
    const input = await screen.findByLabelText('Choisir un fichier');
    await userEvent.upload(input, new File([CSV_OK], 'a.csv', { type: 'text/csv' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Changer de fichier' }));
    expect(screen.getByText('Glissez votre fichier CSV ici')).toBeInTheDocument();
  });

  it('depot par glisser-deposer', async () => {
    login();
    openAdmin('/admin/exports');
    const zone = (await screen.findByText('Glissez votre fichier CSV ici')).closest('.dropzone') as HTMLElement;
    fireEvent.dragOver(zone);
    expect(zone).toHaveClass('over');
    fireEvent.drop(zone, { dataTransfer: { files: [new File([CSV_OK], 'd.csv', { type: 'text/csv' })] } });
    expect(await screen.findByRole('button', { name: 'Changer de fichier' })).toBeInTheDocument();
  });

  it('export CSV : telecharge le fichier et previent', async () => {
    login();
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    openAdmin('/admin/exports');
    await userEvent.click(await screen.findByRole('button', { name: 'Exporter rappels en CSV' }));
    expect(await screen.findByText('Export prêt : le fichier est téléchargé.')).toBeInTheDocument();
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    // la liberation differee (1 s) doit avoir lieu avant la restauration des globaux
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:x'), { timeout: 3000 });
  });

  it('export : un echec serveur est annonce, aucun fichier', async () => {
    login();
    setTransport(failingTransport);
    URL.createObjectURL = vi.fn(() => 'blob:x');
    openAdmin('/admin/exports');
    await userEvent.click(await screen.findByRole('button', { name: 'Exporter exploitations en CSV' }));
    expect(await screen.findByText('Le serveur rencontre un problème. Réessayez dans un moment.')).toBeInTheDocument();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});

describe('Campagnes et surveillance (V2)', () => {
  it('campagnes : explique ce qui viendra', async () => {
    login();
    openAdmin('/admin/campagnes');
    expect(await screen.findByText("Ce que fera l'écran Campagnes")).toBeInTheDocument();
  });

  it('surveillance : carte et prochaines etapes, accessible', async () => {
    login();
    const { container } = openAdmin('/admin/surveillance');
    expect(await screen.findByText('Bientôt dans Surveillance', {}, { timeout: 4000 })).toBeInTheDocument();
    await expectNoSeriousViolations(container);
  });

  it('surveillance : erreur serveur', async () => {
    login();
    setTransport(failingTransport);
    openAdmin('/admin/surveillance');
    expect(await screen.findByRole('button', { name: /Réessayer/ })).toBeInTheDocument();
  });
});
