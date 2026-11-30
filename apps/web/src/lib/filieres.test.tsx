import { afterEach, describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import Dashboard from '../admin/pages/Dashboard';
import { Surveillance } from '../admin/pages/V2Pages';
import { setTransport, type Transport } from '../api/client';
import { session } from '../api/session';
import type { ResolvedParams } from '../api/types';
import { mockTransport } from '../mocks/server';
import { expectNoSeriousViolations } from '../test/a11y';
import { renderApp } from '../test/utils';
import { buildFilieres, packsOf } from './filieres';

afterEach(() => {
  setTransport(null);
  session.clear();
});

const RESOLVED: ResolvedParams = {
  entities: {
    batch: { species: 'espece_a', pack: 'filiere.a@1.1.0', source: 'declaree' },
    animal: { species: 'espece_a', pack: 'filiere.a@1.1.0', source: 'declaree' },
    dog: { species: 'espece_b', pack: 'filiere.b@1.0.0', source: 'implicite' },
  },
  i18n: { fr: { espece_a: 'Espèce A', alias_b: 'Alias B' }, en: { espece_a: 'Species A' } },
};

describe('filieres tirees des packs (R-SPEC-10)', () => {
  it('un pack par filiere, dans l\'ordre des entites', () => {
    expect(packsOf(RESOLVED)).toEqual([
      { code: 'filiere.a', version: '1.1.0', species: 'espece_a' },
      { code: 'filiere.b', version: '1.0.0', species: 'espece_b' },
    ]);
    expect(packsOf(undefined)).toEqual([]);
    expect(packsOf({ entities: { x: { species: 's', pack: 'sans_version', source: 'implicite' } } })).toEqual([]);
  });

  it('alias canonique = premiere speculation, libelle i18n ; repli sur l\'espece puis sur l\'alias', () => {
    const a = { pack: 'filiere.a', version: '1.1.0', level: 'filiere' as const, objects: [], speculations: ['alias_a', 'autre'] };
    const opts = buildFilieres(RESOLVED, [a, undefined]);
    expect(opts).toEqual([
      { value: 'alias_a', label: 'Espèce A', pack: 'filiere.a@1.1.0' },
      { value: 'espece_b', label: 'espece_b', pack: 'filiere.b@1.0.0' },
    ]);
    // le libelle de l'alias prime ; l'anglais est prepare par cle
    const withLabel = { ...a, i18n: { fr: { alias_a: 'Libellé propre' }, en: { alias_a: 'Own label' } } };
    expect(buildFilieres(RESOLVED, [withLabel, undefined])[0].label).toBe('Libellé propre');
    expect(buildFilieres(RESOLVED, [withLabel, undefined], 'en')[0].label).toBe('Own label');
    expect(buildFilieres(RESOLVED, [a, undefined], 'en')[0].label).toBe('Species A');
  });
});

/** Le serveur simule, en memorisant les URL appelees. */
function spy(): { urls: string[]; transport: Transport } {
  const urls: string[] = [];
  return {
    urls,
    transport: async (m, u, i) => {
      urls.push(`${m} ${u}`);
      return mockTransport(m, u, i);
    },
  };
}

describe('filtres du tableau de bord', () => {
  it('viennent des filieres publiees ; la maladie est laissee au serveur', async () => {
    const s = spy();
    setTransport(s.transport);
    session.setTokens('mock-at.u-aicha.1', 'mock-rt.u-aicha.1', 'login');
    const { container } = renderApp(
      <Routes>
        <Route path="/" element={<Dashboard />} />
      </Routes>,
    );
    const group = await screen.findByRole('group', { name: 'Filière' });
    expect(within(group).getByRole('button', { name: 'Toutes filières' })).toBeInTheDocument();
    // libelles = i18n du pack, alias canonique = premiere speculation
    expect(await within(group).findByRole('button', { name: 'Volaille' }, { timeout: 4000 })).toBeInTheDocument();
    expect(within(group).getByRole('button', { name: 'Chien' })).toBeInTheDocument();
    expect(within(group).getByRole('button', { name: 'Porcins' })).toBeInTheDocument();
    await userEvent.click(within(group).getByRole('button', { name: 'Volaille' }));
    await screen.findByText(/Rappels confirmés/);
    const dash = s.urls.filter((u) => u.includes('/dashboard'));
    expect(dash.some((u) => u.includes('speculation=volaille'))).toBe(true);
    expect(dash.every((u) => !u.includes('disease='))).toBe(true);
    await expectNoSeriousViolations(container);
  });

  it('surveillance : premiere filiere publiee par defaut, aucune maladie envoyee', async () => {
    const s = spy();
    setTransport(s.transport);
    session.setTokens('mock-at.u-aicha.1', 'mock-rt.u-aicha.1', 'login');
    renderApp(<Surveillance />);
    await screen.findByRole('button', { name: 'Chien' }, { timeout: 4000 });
    await screen.findByText(/zones publiées/, {}, { timeout: 4000 });
    const dash = s.urls.filter((u) => u.includes('/dashboard'));
    expect(dash.length).toBeGreaterThan(0);
    expect(dash.every((u) => u.includes('speculation=') && !u.includes('disease='))).toBe(true);
  });

  it('surveillance sans filiere publiee : etat vide', async () => {
    setTransport(async (m, u, i) => (u.includes('/params/resolved') ? new Response(JSON.stringify({ entities: {}, i18n: { fr: {} } }), { status: 200, headers: { 'content-type': 'application/json' } }) : mockTransport(m, u, i)));
    session.setTokens('mock-at.u-aicha.1', 'mock-rt.u-aicha.1', 'login');
    renderApp(<Surveillance />);
    expect(await screen.findByText('Aucune filière publiée')).toBeInTheDocument();
  });
});
