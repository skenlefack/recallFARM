import { afterEach, describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setTransport } from '../api/client';
import { failingTransport, login, logout, openAdmin } from './testkit';
import { expectNoSeriousViolations } from '../test/a11y';

afterEach(logout);

describe('Alertes', () => {
  it('liste les alertes ouvertes, filtre par statut et passe l\'accessibilite', async () => {
    login();
    const { container } = openAdmin('/admin/alertes');
    expect(await screen.findByText(/Mortalité 6,8 % en 48 h/)).toBeInTheDocument();
    await expectNoSeriousViolations(container);
    await userEvent.click(screen.getByRole('button', { name: 'Résolues' }));
    expect(await screen.findByText(/Cause :/)).toBeInTheDocument();
    expect(screen.queryByText(/Mortalité 6,8 % en 48 h/)).not.toBeInTheDocument();
  });

  it('prendre en charge annonce le resultat', async () => {
    login();
    openAdmin('/admin/alertes');
    const btns = await screen.findAllByRole('button', { name: 'Prendre en charge' });
    await userEvent.click(btns[0]);
    expect(await screen.findByText(/L'escalade est arrêtée/)).toBeInTheDocument();
  });

  it('une alerte critique ne se resout pas sans cause ni action', async () => {
    login();
    openAdmin('/admin/alertes');
    const row = (await screen.findByText(/Mortalité 6,8 % en 48 h/)).closest('tr') as HTMLElement;
    await userEvent.click(within(row).getByRole('button', { name: 'Résoudre' }));
    const dlg = await screen.findByRole('dialog', { name: "Résoudre l'alerte" });
    await userEvent.click(within(dlg).getByRole('button', { name: 'Marquer comme résolue' }));
    expect(await within(dlg).findByText('La cause est obligatoire pour une alerte critique.')).toBeInTheDocument();
    expect(within(dlg).getByText("L'action menée est obligatoire pour une alerte critique.")).toBeInTheDocument();
    await userEvent.selectOptions(within(dlg).getByLabelText(/Cause identifiée/), within(dlg).getAllByRole('option')[1]);
    await userEvent.type(within(dlg).getByLabelText(/Action menée/), 'Vétérinaire envoyé, lot isolé');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Marquer comme résolue' }));
    await screen.findByText('Aucune alerte ouverte', {}, { timeout: 3000 }).catch(() => undefined);
    expect(screen.queryByRole('dialog', { name: "Résoudre l'alerte" })).not.toBeInTheDocument();
  });

  it('erreur serveur : message et Reessayer', async () => {
    login();
    setTransport(failingTransport);
    openAdmin('/admin/alertes');
    expect(await screen.findByRole('button', { name: /Réessayer/ })).toBeInTheDocument();
  });

  it('un compte sans organisation voit un message clair', async () => {
    login('u-jeanmarc');
    openAdmin('/admin/alertes');
    expect(await screen.findByText('Aucune organisation')).toBeInTheDocument();
  });
});

describe('Utilisateurs', () => {
  it('liste l\'equipe, sans bouton Retirer pour soi-meme', async () => {
    login();
    const { container } = openAdmin('/admin/utilisateurs');
    expect(await screen.findByText('Dr Mbarga')).toBeInTheDocument();
    expect(screen.getByText(/\(vous\)/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retirer Aïcha Nana' })).not.toBeInTheDocument();
    await expectNoSeriousViolations(container);
  });

  it('invitation : numero invalide refuse par l\'API, puis envoi reussi', async () => {
    login();
    openAdmin('/admin/utilisateurs');
    await screen.findByText('Dr Mbarga');
    await userEvent.click(screen.getByRole('button', { name: 'Inviter un membre' }));
    const dlg = await screen.findByRole('dialog', { name: 'Inviter un membre' });
    const send = within(dlg).getByRole('button', { name: "Envoyer l'invitation" });
    expect(send).toBeDisabled();
    await userEvent.type(within(dlg).getByLabelText('Téléphone'), '12');
    await userEvent.click(send);
    expect(await within(dlg).findByText(/./, { selector: '.field-err, [role="alert"]' })).toBeInTheDocument();
    await userEvent.clear(within(dlg).getByLabelText('Téléphone'));
    await userEvent.type(within(dlg).getByLabelText('Téléphone'), '690112233');
    await userEvent.click(send);
    expect(await screen.findByText(/Invitation envoyée par SMS/)).toBeInTheDocument();
  });

  it('retirer un membre demande confirmation', async () => {
    login();
    openAdmin('/admin/utilisateurs');
    await userEvent.click(await screen.findByRole('button', { name: 'Retirer Dr Mbarga' }));
    const dlg = await screen.findByRole('dialog', { name: 'Retirer ce membre ?' });
    await userEvent.click(within(dlg).getByRole('button', { name: 'Annuler' }));
    expect(screen.queryByRole('dialog', { name: 'Retirer ce membre ?' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retirer Dr Mbarga' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Retirer l’accès' }));
    expect(await screen.findByText('Accès retiré.')).toBeInTheDocument();
  });

  it('erreur serveur : Reessayer', async () => {
    login();
    setTransport(failingTransport);
    openAdmin('/admin/utilisateurs');
    expect(await screen.findByRole('button', { name: /Réessayer/ })).toBeInTheDocument();
  });
});
