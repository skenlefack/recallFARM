import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { expectNoSeriousViolations } from '../test/a11y';
import { setTransport, type Transport } from '../api/client';
import { session } from '../api/session';
import { mockTransport } from '../mocks/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkShape, type Json } from '../test/schemaCheck';
import { setLocale } from '../lib/i18n';
import { renderApp } from '../test/utils';
import Subscriptions from './pages/Subscriptions';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const essai = JSON.parse(readFileSync(resolve(process.cwd(), '..', '..', 'docs/contracts/inscription-essai.openapi.json'), 'utf8')) as Json & { components: { schemas: Record<string, Json> } };
const TRIAL = { code: 'essai', plan: 'pro', duration_days: 5, started_at: '2026-12-09T08:00:00Z', expires_at: '2026-12-15T00:00:00Z', last_day: '2026-12-14', timezone: 'Africa/Douala' };

async function login() {
  const r = await mockTransport('POST', '/v1/auth/otp/verify', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: '+237690000002', code: '123456' }) });
  const j = (await r.json()) as { access_token: string; refresh_token: string };
  session.setTokens(j.access_token, j.refresh_token);
}

/** Abonnement programmable ; enregistre les URL de /plans demandees. */
function transport(patch: (s: Record<string, unknown>) => Record<string, unknown>, planUrls: string[]): Transport {
  return async (method, url, init) => {
    const real = await mockTransport(method, url, init);
    if (url.includes('/plans')) planUrls.push(url);
    if (url.includes('/subscriptions/current')) return json(200, patch((await real.json()) as Record<string, unknown>));
    return real;
  };
}

beforeEach(async () => {
  setTransport(mockTransport);
  await login();
});
afterEach(() => {
  setTransport(null);
  session.clear();
});

describe('Abonnement admin : essai, lecture seule, pays des formules (WEB-03)', () => {
  it('le jeu d essai respecte TrialStateView (inscription-essai 0.5.0)', () => {
    expect(checkShape(essai, essai.components.schemas.TrialStateView, TRIAL)).toEqual([]);
  });

  it('essai : pastille et « jusqu\'au {last_day} inclus »', async () => {
    setTransport(transport((s) => ({ ...s, entitlements: { status: 'essai', read_only: false, read_only_reason: null, trial: TRIAL } }), []));
    const { container } = renderApp(<Subscriptions />);
    expect(await screen.findByText('Essai')).toBeInTheDocument();
    expect(screen.getByText(/jusqu'au 14 décembre 2026 inclus/)).toBeInTheDocument();
    await expectNoSeriousViolations(container);
  });

  it.each([
    ['essai_termine', /Essai terminé/],
    ['abonnement_termine', /Abonnement terminé/],
    ['aucun_droit', /Aucun droit actif/],
  ])('lecture seule (%s) : pastille et message', async (reason, re) => {
    setTransport(transport((s) => ({ ...s, entitlements: { status: 'lecture_seule', read_only: true, read_only_reason: reason, trial: null } }), []));
    renderApp(<Subscriptions />);
    expect(await screen.findByText('Lecture seule')).toBeInTheDocument();
    expect(screen.getByText(re)).toBeInTheDocument();
    expect(screen.queryByText(/Essai en cours/)).toBeNull();
  });

  it('essai en anglais : date formatee en anglais', async () => {
    setLocale('en');
    try {
      setTransport(transport((s) => ({ ...s, entitlements: { status: 'essai', read_only: false, read_only_reason: null, trial: TRIAL } }), []));
      renderApp(<Subscriptions />);
      expect(await screen.findByText(/until December 14, 2026 inclusive/)).toBeInTheDocument();
    } finally {
      setLocale('fr');
    }
  });

  it('read_only_reason inconnue : message par defaut, jamais la cle', async () => {
    setTransport(transport((s) => ({ ...s, entitlements: { status: 'lecture_seule', read_only: true, read_only_reason: 'nouvelle_raison', trial: null } }), []));
    renderApp(<Subscriptions />);
    expect(await screen.findByText('Le compte est en lecture seule.')).toBeInTheDocument();
    expect(screen.queryByText(/sub\.ro\./)).toBeNull();
  });

  it('country de l\'abonnement : /plans?country=<country>', async () => {
    const urls: string[] = [];
    setTransport(transport((s) => ({ ...s, country: 'SN' }), urls));
    renderApp(<Subscriptions />);
    await waitFor(() => expect(urls.some((u) => /country=SN/.test(u))).toBe(true));
    // aucun pays code en dur : les seuls pays demandes sont celui de l'abonnement
    expect(urls.filter((u) => /country=/.test(u)).every((u) => /country=SN$/.test(u))).toBe(true);
  });

  it('country absent : repli, /plans sans pays', async () => {
    const urls: string[] = [];
    setTransport(transport((s) => ({ ...s, country: undefined }), urls));
    renderApp(<Subscriptions />);
    await waitFor(() => expect(urls.length).toBeGreaterThan(0));
    expect(urls.some((u) => /country=/.test(u))).toBe(false);
  });
});
