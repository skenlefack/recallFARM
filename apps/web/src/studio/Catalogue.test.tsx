import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { setTransport } from '../api/client';
import type { StudioPack } from '../api/types';
import { versions } from '../mocks/db';
import { failingTransport, login, logout } from '../admin/testkit';
import { renderApp } from '../test/utils';
import { expectNoSeriousViolations } from '../test/a11y';
import Catalogue, { OpenPack, StudioIndex, pickDefaultPack, pickOpenVersion } from './Catalogue';

// ecrans entiers + axe-core : lents sous la mesure de couverture (v8) ; timeout releve pour CE fichier seulement
vi.setConfig({ testTimeout: 15_000 });

afterEach(logout);

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

const studio = (route: string) =>
  renderApp(
    <>
      <Routes>
        <Route path="/admin/studio" element={<StudioIndex />} />
        <Route path="/admin/studio/packs" element={<Catalogue />} />
        <Route path="/admin/studio/p/:code" element={<OpenPack />} />
        <Route path="/admin/studio/v/:versionId/:section" element={<p>Espace de travail</p>} />
      </Routes>
      <Where />
    </>,
    route,
  );

const pack = (over: Partial<StudioPack>): StudioPack => ({ code: 'x', level: 'global', ...over }) as StudioPack;

describe('pickDefaultPack', () => {
  it('prefere un brouillon (hors organisation), puis le pack pays, puis une version ouverte, puis le premier', () => {
    const draft = (status: string) => ({ id: 'v', version: '1.0.0', status }) as StudioPack['draft'];
    expect(pickDefaultPack([pack({ code: 'a', level: 'pays' }), pack({ code: 'b', level: 'filiere', draft: draft('brouillon') })])?.code).toBe('b');
    expect(pickDefaultPack([pack({ code: 'a', level: 'org', draft: draft('brouillon') }), pack({ code: 'c', level: 'pays' })])?.code).toBe('c');
    expect(pickDefaultPack([pack({ code: 'a', level: 'global' }), pack({ code: 'd', level: 'filiere', draft: draft('en_revue') })])?.code).toBe('d');
    expect(pickDefaultPack([pack({ code: 'e' }), pack({ code: 'f' })])?.code).toBe('e');
    expect(pickDefaultPack([])).toBeUndefined();
  });
});

describe('pickOpenVersion', () => {
  it('prefere la premiere version en cours, sinon la derniere publiee, sinon la derniere', () => {
    const v = (id: string, status: string) => ({ id, status });
    expect(pickOpenVersion([v('a', 'publie'), v('b', 'en_revue'), v('c', 'brouillon')])?.id).toBe('b');
    expect(pickOpenVersion([v('a', 'publie'), v('b', 'retire'), v('c', 'publie')])?.id).toBe('c');
    expect(pickOpenVersion([v('a', 'retire'), v('b', 'retire')])?.id).toBe('b');
    expect(pickOpenVersion([])).toBeUndefined();
  });
});

describe('Catalogue des packs', () => {
  it('liste les packs et passe l’accessibilite', async () => {
    login('u-jeanmarc');
    const { container } = studio('/admin/studio/packs');
    expect(await screen.findByRole('heading', { level: 1, name: 'Packs de paramétrage' })).toBeInTheDocument();
    expect(await screen.findByText('pays.CM')).toBeInTheDocument();
    await expectNoSeriousViolations(container);
  });

  it('filtre « pays » : seuls les packs pays restent', async () => {
    login('u-jeanmarc');
    studio('/admin/studio/packs');
    await screen.findByText('pays.CM');
    const filters = screen.getAllByRole('button', { pressed: false });
    const pays = filters.find((b) => /pays/i.test(b.textContent ?? ''));
    expect(pays).toBeDefined();
    await userEvent.click(pays as HTMLElement);
    expect(pays).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('pays.CM')).toBeInTheDocument();
    expect(screen.queryByText('filiere.volaille')).not.toBeInTheDocument();
  });

  it('nouveau brouillon : cree puis ouvre l’espace de travail', async () => {
    login('u-jeanmarc');
    studio('/admin/studio/packs');
    const row = (await screen.findByText('pays.CM')).closest('tr') as HTMLElement;
    await userEvent.click(within(row).getByRole('button', { name: 'Nouveau brouillon' }));
    // le numero est laisse au serveur : le dialogue l'explique, le champ est vide
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau brouillon' });
    expect(within(dialog).getByLabelText(/Numéro de version/)).toHaveValue('');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Créer le brouillon' }));
    expect(await screen.findByText('Espace de travail')).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/admin\/studio\/v\/.+\/protocoles$/);
  });

  it('nouveau brouillon : Annuler ferme le dialogue sans rien creer', async () => {
    login('u-jeanmarc');
    studio('/admin/studio/packs');
    const row = (await screen.findByText('filiere.canin')).closest('tr') as HTMLElement;
    const before = versions.length;
    await userEvent.click(within(row).getByRole('button', { name: 'Nouveau brouillon' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau brouillon' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(versions).toHaveLength(before);
  });

  it('erreur serveur : Reessayer', async () => {
    login('u-jeanmarc');
    setTransport(failingTransport);
    studio('/admin/studio/packs');
    expect(await screen.findByRole('button', { name: /Réessayer/ })).toBeInTheDocument();
  });

  it('seule la relecture : etat vide explicite et retour a tous les packs', async () => {
    login('u-jeanmarc');
    studio('/admin/studio/packs?statut=en_revue');
    expect(await screen.findByText('org.coop-centre')).toBeInTheDocument();
    expect(screen.queryByText('pays.CM')).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Voir tous les packs' }));
    expect(await screen.findByText('pays.CM')).toBeInTheDocument();
  });
});

describe('Entrees du studio', () => {
  it('/admin/studio ouvre le brouillon en cours', async () => {
    login('u-jeanmarc');
    studio('/admin/studio');
    expect(await screen.findByText('Espace de travail')).toBeInTheDocument();
    // le serveur simule est a etat (un test precedent cree un brouillon) : on verifie que la cible est un brouillon hors organisation
    const id = /^\/admin\/studio\/v\/(.+)\/protocoles$/.exec(screen.getByTestId('where').textContent ?? '')?.[1];
    const target = versions.find((v) => v.id === id);
    expect(target?.status).toBe('brouillon');
    expect(target?.content.level).not.toBe('org');
  });

  it('/admin/studio/p/:code ouvre la version utile du pack', async () => {
    login('u-jeanmarc');
    studio('/admin/studio/p/pays.CM');
    expect(await screen.findByText('Espace de travail')).toBeInTheDocument();
    const expected = pickOpenVersion(versions.filter((v) => v.pack === 'pays.CM'));
    expect(expected).toBeDefined();
    expect(screen.getByTestId('where')).toHaveTextContent(`/admin/studio/v/${expected?.id}/protocoles`);
  });

  it('un pack inconnu renvoie au catalogue', async () => {
    login('u-jeanmarc');
    studio('/admin/studio/p/inconnu.XX');
    expect(await screen.findByRole('heading', { level: 1, name: 'Packs de paramétrage' })).toBeInTheDocument();
  });

  it('erreur serveur sur l’ouverture d’un pack', async () => {
    login('u-jeanmarc');
    setTransport(failingTransport);
    studio('/admin/studio/p/pays.CM');
    expect(await screen.findByRole('button', { name: /Réessayer/ })).toBeInTheDocument();
  });
});
