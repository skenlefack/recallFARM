import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { setTransport } from '../api/client';
import { session } from '../api/session';
import { mockTransport } from '../mocks/server';
import { renderApp } from '../test/utils';
import { versions } from '../mocks/db';
import type { PackContent } from '../api/types';
import Workspace, { WarningsNotice } from './Workspace';

// ecrans entiers + axe-core : lents sous la mesure de couverture (v8) ; timeout releve pour CE fichier seulement
vi.setConfig({ testTimeout: 15_000 });

afterEach(() => {
  setTransport(null);
  session.clear();
});

describe('Studio workspace', () => {
  it('renders the protocol editor, frise, diff and test vectors from the API', async () => {
    setTransport(mockTransport);
    session.setTokens('mock-at.u-jeanmarc.1', 'mock-rt.u-jeanmarc.1', 'login');
    renderApp(
      <Routes>
        <Route path="/admin/studio/v/:versionId/:section" element={<Workspace />} />
      </Routes>,
      '/admin/studio/v/v-porcin-200/protocoles',
    );
    expect(await screen.findByRole('heading', { name: 'Porcelets, de la naissance au sevrage' })).toBeInTheDocument();
    expect(await screen.findByRole('img', { name: /Frise : fer j3/i })).toBeInTheDocument();
    expect(await screen.findByText('24 / 24 réussis', {}, { timeout: 4000 })).toBeInTheDocument();
    expect(await screen.findByText('+ etape mycoplasme.rappel')).toBeInTheDocument();
    expect(screen.getByText('− fer.declencheur: +2 j')).toBeInTheDocument();
    const steps = screen.getByRole('region', { name: 'Étapes' });
    expect(within(steps).getByDisplayValue('animal.sexe == "M"')).toBeInTheDocument();
  });

  it('stops the author from reviewing their own version (RG-PAR-04)', async () => {
    setTransport(mockTransport);
    session.setTokens('mock-at.u-aicha.1', 'mock-rt.u-aicha.1', 'login');
    renderApp(
      <Routes>
        <Route path="/admin/studio/v/:versionId/:section" element={<Workspace />} />
      </Routes>,
      '/admin/studio/v/v-org-030/protocoles',
    );
    const btns = await screen.findAllByRole('button', { name: 'Relire et décider' });
    await userEvent.click(btns[0]);
    // the author is stopped before any request: no review dialog opens
    expect(screen.queryByRole('dialog', { name: 'Relecture vétérinaire' })).not.toBeInTheDocument();
    const notice = await screen.findByText(/Règle des quatre yeux · RG-PAR-04/);
    expect(notice.closest('[role="alert"]')).toHaveTextContent(/ne pouvez pas la relire vous-même/);
  });

  it('shows non-blocking validation warnings from the server (country pack without phone block)', async () => {
    setTransport(mockTransport);
    session.setTokens('mock-at.u-jeanmarc.1', 'mock-rt.u-jeanmarc.1', 'login');
    const cm = versions.find((v) => v.pack === 'pays.CM');
    expect(cm).toBeDefined();
    // version pays dediee, sans bloc phone : le test ne depend pas d'un defaut des donnees de demonstration
    const { phone: _phone, ...withoutPhone } = cm!.content;
    void _phone;
    const dedicated = { ...cm!, id: 'v-pays-sans-phone', status: 'brouillon' as const, content: withoutPhone as PackContent };
    versions.push(dedicated);
    try {
      renderApp(
        <Routes>
          <Route path="/admin/studio/v/:versionId/:section" element={<Workspace />} />
        </Routes>,
        `/admin/studio/v/${dedicated.id}/protocoles`,
      );
      const warn = await screen.findByTestId('validation-warnings');
      expect(warn.closest('[role="status"]')).not.toBeNull();
      expect(warn).toHaveTextContent('1 avertissement, qui ne bloque pas la publication');
      expect(warn).toHaveTextContent(/aucun bloc phone : les inscriptions par SMS \(OTP\)/);
      // la relecture n'est pas bloquee par un avertissement
      expect((await screen.findAllByRole('button', { name: 'Demander la relecture' }))[0]).toBeEnabled();
    } finally {
      versions.splice(versions.indexOf(dedicated), 1);
    }
  });

  it('a country pack with a phone block gets no warning', async () => {
    // on attend la reponse reelle de POST /studio/versions/:id/validate, pas un delai fixe
    let validated = false;
    setTransport(async (method, url, init) => {
      const res = await mockTransport(method, url, init);
      if (method === 'POST' && /\/studio\/versions\/[^/]+\/validate/.test(url)) validated = true;
      return res;
    });
    session.setTokens('mock-at.u-jeanmarc.1', 'mock-rt.u-jeanmarc.1', 'login');
    const cm = versions.find((v) => v.pack === 'pays.CM');
    renderApp(
      <Routes>
        <Route path="/admin/studio/v/:versionId/:section" element={<Workspace />} />
      </Routes>,
      `/admin/studio/v/${cm?.id}/protocoles`,
    );
    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument();
    await waitFor(() => expect(validated).toBe(true));
    await act(async () => undefined);
    expect(screen.queryByTestId('validation-warnings')).not.toBeInTheDocument();
  });

  it('shows no warning block when the server returns none, and pluralises', () => {
    const { unmount } = renderApp(<WarningsNotice warnings={[]} />);
    expect(screen.queryByTestId('validation-warnings')).not.toBeInTheDocument();
    unmount();
    renderApp(<WarningsNotice warnings={[{ path: 'a', message: 'm1' }, { path: 'b', message: 'm2' }]} />);
    expect(screen.getByTestId('validation-warnings')).toHaveTextContent('2 avertissements, qui ne bloquent pas la publication');
  });
});
