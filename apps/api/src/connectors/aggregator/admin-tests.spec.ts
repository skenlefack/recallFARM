/**
 * I-07 (ADR-017 D2, D5, contrat AggregatorTestDto / AggregatorTestView) : executeur des tests admin.
 * Rapports sans message de l'agregateur, paiement_plafonne sur version approuvee par le chemin du checkout, 5/min/admin.
 * Reponses : fixtures I-08a ; cles FICTIVES ; serveur simule.
 */
import { AppError } from '../../common/errors';
import { KvService } from '../../common/kv.service';
import { FAKE_ENV, fixture, loadModel, nokashClient, type Reply } from '../../testing/nokash-kit';
import { initiationStep, PaymentProviderError, storedInitiationStep } from '../../billing/payment.providers';
import { AdminActor, AdminTestPorts, AdminTestReport, AdminTestRunner, LoadedTestVersion, modeCap, reportStep, TestIdTakenError } from './admin-tests';
import type { AggregatorDescriptor } from './descriptor.types';

const ADMIN: AdminActor = { id: '7d1c2b3a-4e5f-4a6b-8c9d-0e1f2a3b4c5d', platformAdmin: true, ops: false };
const OPS: AdminActor = { id: '8d1c2b3a-4e5f-4a6b-8c9d-0e1f2a3b4c5d', platformAdmin: false, ops: true };
const NOBODY: AdminActor = { id: '9d1c2b3a-4e5f-4a6b-8c9d-0e1f2a3b4c5d', platformAdmin: false, ops: false };
const TEST_ID = '2f0e4c6a-8b1d-4e3f-9a5c-7b6d8e0f1a2b';
const reply = (id: string): Reply => ({ status: fixture(id).response.http_status, body: fixture(id).response.body });

function setup(replies: Reply[], state: LoadedTestVersion['state'] = 'brouillon', over: Parameters<typeof nokashClient>[0] = {}) {
  const { client, calls } = nokashClient({ replies, ...over });
  const recorded: Array<Parameters<AdminTestPorts['record']>[0]> = [];
  const ports: AdminTestPorts = {
    load: jest.fn(async (code, version) => (code === 'nokash' && version === 1 ? { aggregator_id: 'a1', version_id: 'v1', state, sha256: 'f'.repeat(64), client } : null)),
    record: jest.fn(async (row) => {
      recorded.push(row);
      return { ran_at: new Date('2026-12-04T10:00:00Z') };
    }),
    testCheckout: jest.fn(async (input) => ({ payment_id: input.id, status: 'en_attente', step: initiationStep(null, 12) })),
  };
  return { runner: new AdminTestRunner(ports, new KvService()), ports, calls, recorded };
}

describe('m-6 : meme identifiant enregistre entre-temps par une requete simultanee', () => {
  it('le perdant rend le rapport du gagnant (rejeu), jamais une erreur ; sans rejeu ou pour une autre erreur, l erreur remonte', async () => {
    const { runner, ports } = setup([reply('01-options-payin')]);
    const stored = { id: TEST_ID, kind: 'connexion', version: 1, sha256: 'f'.repeat(64), passed: true, ran_at: '2026-12-04T09:59:59.000Z', ran_by: ADMIN.id, payment_id: null, steps: [] } as AdminTestReport;
    ports.replay = jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(stored);
    (ports.record as jest.Mock).mockRejectedValueOnce(new TestIdTakenError());
    await expect(runner.run('nokash', { id: TEST_ID, kind: 'connexion', version: 1, country: 'CM' }, OPS)).resolves.toBe(stored);
    expect(ports.replay).toHaveBeenCalledTimes(2);

    const other = setup([reply('01-options-payin'), reply('01-options-payin')]);
    (other.ports.record as jest.Mock).mockRejectedValueOnce(new TestIdTakenError());
    await expect(other.runner.run('nokash', { id: TEST_ID, kind: 'connexion', version: 1, country: 'CM' }, OPS)).rejects.toBeInstanceOf(TestIdTakenError); // no replay port
    (other.ports.record as jest.Mock).mockRejectedValueOnce(new Error('panne'));
    other.ports.replay = jest.fn().mockResolvedValue(null);
    await expect(other.runner.run('nokash', { id: TEST_ID, kind: 'connexion', version: 1, country: 'CM' }, OPS)).rejects.toThrow('panne');
    expect(other.ports.replay).toHaveBeenCalledTimes(1); // only the check before the run: a plain failure is not a replay
  });
});

describe('m-6 : un essai paye deja lance n est jamais enregistre depuis un rejeu', () => {
  const busy = () => new AppError('CONFLICT', 'en cours', { details: { rule: 'PAY-AGG-TEST-IN-PROGRESS', payment_id: TEST_ID } });
  const dto = { id: TEST_ID, kind: 'paiement_plafonne' as const, version: 1, method: 'orange_money', phone: '+237690000001', country: 'CM', amount: { amount_minor: 100, currency: 'XAF' } };
  it('le rapport stocke du gagnant s il existe ; sinon 409 ; une autre erreur remonte ; rien n est enregistre', async () => {
    const t = setup([], 'approuvee');
    const stored = { id: TEST_ID, kind: 'paiement_plafonne', version: 1, sha256: 'f'.repeat(64), passed: false, ran_at: '2026-12-04T09:59:59.000Z', ran_by: ADMIN.id, payment_id: TEST_ID, steps: [] } as AdminTestReport;
    (t.ports.testCheckout as jest.Mock).mockRejectedValue(busy());
    t.ports.replay = jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(stored).mockResolvedValue(null);
    const fromStore = await t.runner.run('nokash', dto, ADMIN);
    expect(fromStore).toBe(stored);
    expect(fromStore).not.toHaveProperty('replayed'); // BE-A02-17: a recorded report never carries the flag
    await expect(t.runner.run('nokash', dto, ADMIN)).rejects.toMatchObject({ extra: { details: { rule: 'PAY-AGG-TEST-IN-PROGRESS' } } });
    (t.ports.testCheckout as jest.Mock).mockRejectedValue(new AppError('CONFLICT', 'autre', { details: { rule: 'PAY-IDEMPOTENCY' } }));
    await expect(t.runner.run('nokash', dto, ADMIN)).rejects.toMatchObject({ extra: { details: { rule: 'PAY-IDEMPOTENCY' } } });
    expect(t.ports.record).not.toHaveBeenCalled();
  });

  it('un essai ancien sans rapport (replayed) : rapport relu du paiement, rendu, jamais enregistre', async () => {
    const t = setup([], 'approuvee');
    const ranAt = new Date('2026-12-04T08:00:00Z');
    (t.ports.testCheckout as jest.Mock).mockResolvedValue({ payment_id: TEST_ID, status: 'confirme', replayed: true, ran_at: ranAt, step: storedInitiationStep({ outcome: 'accepte' }) });
    const r = await t.runner.run('nokash', dto, ADMIN);
    expect(r).toEqual({ id: TEST_ID, kind: 'paiement_plafonne', version: 1, sha256: 'f'.repeat(64), passed: true, ran_at: ranAt.toISOString(), ran_by: ADMIN.id, payment_id: TEST_ID, steps: [{ name: 'initiate', ok: true, outcome: 'accepte', latency_ms: 0, rule_index: null, error: null }], replayed: true });
    expect(t.ports.record).not.toHaveBeenCalled();
  });

  it('storedInitiationStep : issue et code d erreur enregistres ; rien d enregistre ou inconnu : inconnu, non ok', () => {
    expect(storedInitiationStep({ outcome: 'refus_sur', error_code: 'http_400' })).toMatchObject({ ok: false, outcome: 'refus_sur', error: null });
    expect(storedInitiationStep({ outcome: 'inconnu', error_code: 'network' })).toMatchObject({ ok: false, outcome: 'inconnu', error: 'reseau' });
    expect(storedInitiationStep({ error_code: 'garde_sortie' })).toMatchObject({ ok: false, outcome: 'inconnu', error: 'garde_sortie' });
    expect(storedInitiationStep({ outcome: 'bizarre', error_code: 3 })).toMatchObject({ ok: false, outcome: 'inconnu', error: null });
    expect(storedInitiationStep(null)).toMatchObject({ ok: false, outcome: 'inconnu', error: null, latency_ms: 0 });
  });
});

describe('connexion et solde (sans argent)', () => {
  it('connexion : sonde des options payin, rapport sans message, enregistre avec l\'empreinte', async () => {
    const { runner, calls, recorded } = setup([reply('01-options-payin')]);
    const r = await runner.run('nokash', { id: TEST_ID, kind: 'connexion', version: 1, country: 'CM' }, OPS);
    expect(r).toEqual({
      id: TEST_ID,
      kind: 'connexion',
      version: 1,
      sha256: 'f'.repeat(64),
      passed: true,
      ran_at: '2026-12-04T10:00:00.000Z',
      ran_by: OPS.id,
      payment_id: null,
      steps: [{ name: 'probe', ok: true, http_status: 200, outcome: 'accepte', latency_ms: expect.any(Number), rule_index: 0, error: null }],
    });
    expect(calls).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ aggregator_id: 'a1', version_id: 'v1', kind: 'connexion', passed: true, ran_by: OPS.id, payment_id: null });
    expect(JSON.stringify(r)).not.toMatch(/success|paymentMethods|MTN_MOMO/);
  });

  it('solde : code d\'auth puis solde ; ni le code, ni le message, ni le montant, ni une cle dans le rapport', async () => {
    const { runner } = setup([{ body: { status: 'LOGIN_SUCCESS', data: 'code-auth-FICTIF-123', message: 'clé de la requête généré avec succès' } }, reply('06-solde')]);
    // Contract 0.5.0: the template has no balance.result (totalBalance is multi-currency): only the outcome is reported.
    expect(loadModel().descriptor.payment.balance!.result).toBeUndefined();
    const r = await runner.run('nokash', { id: TEST_ID, kind: 'solde', version: 1 }, ADMIN);
    expect(r.passed).toBe(true);
    expect(Object.keys(r.steps[1]).sort()).toEqual(['error', 'http_status', 'latency_ms', 'name', 'ok', 'outcome', 'rule_index']);
    expect(r.steps.map((s) => [s.name, s.ok, s.outcome])).toEqual([
      ['pre', true, 'accepte'],
      ['balance', true, 'accepte'],
    ]);
    const text = JSON.stringify(r);
    for (const leak of ['code-auth-FICTIF-123', 'clé', '4200', 'totalBalance', 'anonymise', ...Object.values(FAKE_ENV), encodeURIComponent(FAKE_ENV.NOKASH_I_SPACE_KEY)]) expect(text).not.toContain(leak);
  });

  it('echec : 403 Unauthorized -> non reussi, statut HTTP et classe seulement', async () => {
    const { runner } = setup([reply('03-statut-formulaire-inconnu')]);
    const r = await runner.run('nokash', { id: TEST_ID, kind: 'connexion', version: 1, country: 'CM' }, ADMIN);
    expect(r.passed).toBe(false);
    expect(r.steps[0]).toMatchObject({ ok: false, http_status: 403, outcome: 'inconnu', error: null });
    expect(JSON.stringify(r)).not.toContain('Unauthorized');
  });

  it('pays requis par la sonde ; sonde ou solde non decrits : 422 PAY-AGG-TEST-KIND', async () => {
    const { runner } = setup([]);
    await expect(runner.run('nokash', { id: TEST_ID, kind: 'connexion', version: 1 }, ADMIN)).rejects.toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });
    const d = loadModel().descriptor;
    const bare = { ...d, payment: { ...d.payment, probe: undefined, balance: undefined } } as AggregatorDescriptor;
    const t = setup([], 'brouillon', { descriptor: bare });
    for (const kind of ['connexion', 'solde'] as const)
      await expect(t.runner.run('nokash', { id: TEST_ID, kind, version: 1, country: 'CM' }, ADMIN)).rejects.toMatchObject({ status: 422, extra: { details: { rule: 'PAY-AGG-TEST-KIND' } } });
  });

  it('R9 a l\'execution : reference interdite -> 422 PAY-AGG-SECRET-REF, rien n\'est envoye ni enregistre', async () => {
    const d = loadModel().descriptor;
    const leak = { ...d, payment: { ...d.payment, probe: { ...d.payment.probe!, url: '/x?k=${env:NOKASH_I_SPACE_KEY}' } } } as AggregatorDescriptor;
    const t = setup([], 'brouillon', { descriptor: leak });
    const e = await t.runner.run('nokash', { id: TEST_ID, kind: 'connexion', version: 1, country: 'CM' }, ADMIN).catch((x) => x);
    expect(e).toMatchObject({ status: 422, extra: { details: { rule: 'PAY-AGG-SECRET-REF', path: 'payment.probe.url' } } });
    expect(JSON.stringify(e.getResponse())).not.toContain(FAKE_ENV.NOKASH_I_SPACE_KEY);
    expect(t.calls).toHaveLength(0);
    expect(t.recorded).toHaveLength(0);
  });

  it('une erreur inattendue remonte telle quelle', async () => {
    const t = setup([]);
    (t.ports.load as jest.Mock).mockRejectedValueOnce(new Error('base'));
    await expect(t.runner.run('nokash', { id: TEST_ID, kind: 'connexion', version: 1, country: 'CM' }, ADMIN)).rejects.toThrow('base');
    const u = setup([]);
    jest.spyOn(u.ports, 'testCheckout').mockRejectedValueOnce(new Error('boom'));
    await expect(u.runner.run('nokash', { id: TEST_ID, kind: 'paiement_plafonne', version: 1, method: 'orange_money', phone: '+237690000001', country: 'CM', amount: { amount_minor: 200, currency: 'XAF' } }, ADMIN)).rejects.toThrow();
  });
});

describe('droits, version, limite de debit', () => {
  it('ni admin ni ops : 403 ; ops ne lance pas de paiement ; type inconnu : 422 ; version inconnue : 404', async () => {
    const { runner } = setup([]);
    await expect(runner.run('nokash', { id: TEST_ID, kind: 'connexion', version: 1 }, NOBODY)).rejects.toMatchObject({ status: 403 });
    await expect(runner.run('nokash', { id: TEST_ID, kind: 'paiement_plafonne', version: 1 }, OPS)).rejects.toMatchObject({ status: 403 });
    await expect(runner.run('nokash', { id: TEST_ID, kind: 'autre' as never, version: 1 }, ADMIN)).rejects.toMatchObject({ status: 422, extra: { details: { rule: 'PAY-AGG-TEST-KIND' } } });
    await expect(runner.run('nokash', { id: TEST_ID, kind: 'connexion', version: 2, country: 'CM' }, ADMIN)).rejects.toMatchObject({ status: 404 });
  });

  it('5 tests par minute et par administrateur, puis 429 avec delai ; un autre administrateur n\'est pas bloque', async () => {
    const replies = Array.from({ length: 7 }, () => reply('01-options-payin'));
    const { runner } = setup(replies);
    for (let i = 0; i < 5; i++) await runner.run('nokash', { id: TEST_ID, kind: 'connexion', version: 1, country: 'CM' }, ADMIN);
    const e = await runner.run('nokash', { id: TEST_ID, kind: 'connexion', version: 1, country: 'CM' }, ADMIN).catch((x) => x);
    expect(e).toMatchObject({ status: 429, extra: { details: { rule: 'PAY-AGG-TEST-RATE', retry_after_s: expect.any(Number) } } });
    await expect(runner.run('nokash', { id: TEST_ID, kind: 'connexion', version: 1, country: 'CM' }, OPS)).resolves.toMatchObject({ passed: true });
  });
});

describe('paiement_plafonne', () => {
  const dto = { id: TEST_ID, kind: 'paiement_plafonne' as const, version: 1, method: 'orange_money', phone: '+237690000001', country: 'CM', amount: { amount_minor: 200, currency: 'XAF' } };

  it('version brouillon ou soumise : 422 PAY-AGG-TEST-UNAPPROVED, aucun paiement', async () => {
    for (const state of ['brouillon', 'soumise', 'retiree'] as const) {
      const t = setup([], state);
      await expect(t.runner.run('nokash', dto, ADMIN)).rejects.toMatchObject({ status: 422, extra: { details: { rule: 'PAY-AGG-TEST-UNAPPROVED' } } });
      expect(t.ports.testCheckout).not.toHaveBeenCalled();
    }
  });

  it('version approuvee : chemin du checkout (meme id), rapport avec payment_id', async () => {
    const t = setup([], 'approuvee');
    const r = await t.runner.run('nokash', dto, ADMIN);
    expect(t.ports.testCheckout).toHaveBeenCalledWith({ id: TEST_ID, code: 'nokash', version: 1, method: 'orange_money', phone: '+237690000001', amount_minor: 200, currency: 'XAF', country: 'CM', actor_id: ADMIN.id });
    expect(r).toMatchObject({ passed: true, payment_id: TEST_ID, steps: [{ name: 'initiate', ok: true, outcome: 'accepte' }] });
  });

  it('montant au-dessus du plafond du mode, autre devise, mode sans plafond : 422 PAY-LIMIT', async () => {
    let t = setup([], 'active');
    await expect(t.runner.run('nokash', { ...dto, amount: { amount_minor: 1001, currency: 'XAF' } }, ADMIN)).rejects.toMatchObject({ extra: { details: { rule: 'PAY-LIMIT', max_amount_minor: 1000 } } });
    await expect(t.runner.run('nokash', { ...dto, amount: { amount_minor: 200, currency: 'EUR' } }, ADMIN)).rejects.toMatchObject({ extra: { details: { rule: 'PAY-LIMIT' } } });
    t = setup([], 'active', { mode: 'production' });
    await expect(t.runner.run('nokash', dto, ADMIN)).rejects.toMatchObject({ extra: { details: { rule: 'PAY-LIMIT' } } });
    expect(t.ports.testCheckout).not.toHaveBeenCalled();
  });

  it('BE-A02-9 : un moyen a redirection ou a champs du payeur (la carte) : 422 PAY-AGG-TEST-KIND reason redirection, avant le telephone ; le telephone est exige que sans redirection', async () => {
    for (const variant of [{ redirect: true }, { payer_fields: [{ name: 'payer_name' }] }]) {
      const t = setup([], 'active');
      (t.ports.load as jest.Mock).mockImplementation(async () => {
        const loaded = await (setup([], 'active').ports.load as jest.Mock)('nokash', 1);
        loaded.client.descriptor.payment.methods = { carte: variant };
        return loaded;
      });
      await expect(t.runner.run('nokash', { ...dto, method: 'carte', phone: undefined }, ADMIN)).rejects.toMatchObject({ extra: { details: { rule: 'PAY-AGG-TEST-KIND', reason: 'redirection' } } });
      expect(t.ports.testCheckout).not.toHaveBeenCalled();
    }
    const t = setup([], 'active');
    await expect(t.runner.run('nokash', { ...dto, phone: undefined }, ADMIN)).rejects.toMatchObject({ status: 422, extra: { fields: { phone: 'requis' } } });
  });

  it('BE-A02-9 : sans sonde decrite, connexion = 422 PAY-AGG-TEST-KIND reason type_inconnu', async () => {
    const t = setup([], 'active');
    (t.ports.load as jest.Mock).mockImplementation(async () => {
      const loaded = await (setup([], 'active').ports.load as jest.Mock)('nokash', 1);
      delete loaded.client.descriptor.payment.probe;
      return loaded;
    });
    await expect(t.runner.run('nokash', { id: TEST_ID, kind: 'connexion', version: 1 }, ADMIN)).rejects.toMatchObject({ extra: { details: { rule: 'PAY-AGG-TEST-KIND', reason: 'type_inconnu' } } });
  });

  it('BE-A02-9 : un rejeu (meme id) rend le rapport enregistre AVANT la limite de debit, sans rien envoyer', async () => {
    const t = setup([], 'brouillon');
    const stored = { id: TEST_ID, kind: 'connexion' as const, version: 1, sha256: 'a'.repeat(64), passed: true, ran_at: '2026-12-04T10:00:00.000Z', ran_by: ADMIN.id, payment_id: null, steps: [] };
    (t.ports as { replay?: unknown }).replay = jest.fn(async () => stored);
    for (let i = 0; i < 8; i++) await expect(t.runner.run('nokash', { id: TEST_ID, kind: 'connexion', version: 1 }, ADMIN)).resolves.toEqual(stored);
    expect(t.ports.load).not.toHaveBeenCalled();
  });

  it('montant non entier : 422 VALIDATION_ERROR, aucun paiement (revue m3)', async () => {
    const t = setup([], 'active');
    await expect(t.runner.run('nokash', { ...dto, amount: { amount_minor: 200.5, currency: 'XAF' } }, ADMIN)).rejects.toMatchObject({ status: 422, extra: { fields: { amount: expect.any(String) } } });
    expect(t.ports.testCheckout).not.toHaveBeenCalled();
  });

  it('champs manquants : 422 VALIDATION_ERROR', async () => {
    const t = setup([], 'active');
    await expect(t.runner.run('nokash', { id: TEST_ID, kind: 'paiement_plafonne', version: 1 }, ADMIN)).rejects.toMatchObject({ status: 422, extra: { fields: { method: 'requis', amount: 'requis', country: 'requis' } } });
  });

  it('initiation refusee : rapport non reussi, code de notre cote ou classe, sans message', async () => {
    const t = setup([], 'active');
    (t.ports.testCheckout as jest.Mock).mockResolvedValueOnce({ payment_id: TEST_ID, status: 'echoue', step: initiationStep(new PaymentProviderError('refus_sur', 'NOKASH : REQUEST_BAD_INFOS montant invalide', true, 'nokash'), 30) });
    const r = await t.runner.run('nokash', dto, ADMIN);
    expect(r).toMatchObject({ passed: false, steps: [{ name: 'initiate', ok: false, outcome: 'refus_sur', error: null }] });
    expect(JSON.stringify(r)).not.toContain('BAD_INFOS');
  });
});

describe('initiationStep et reportStep', () => {
  it("erreur portant l'etape de l'appel : http_status et rule_index gardes (revue m3)", () => {
    const step = { name: 'initiate', ok: false, http_status: 200, outcome: 'refus_sur' as const, latency_ms: 9, rule_index: 1, error: null };
    expect(initiationStep(new PaymentProviderError('refus_sur', 'x', true, 'nokash', step), 40)).toEqual({ ...step, latency_ms: 40 });
  });

  it('erreurs typees, HTTP, erreurs inconnues', () => {
    expect(initiationStep(new PaymentProviderError('delai', 'x', false), 1)).toMatchObject({ ok: false, outcome: 'inconnu', error: 'delai' });
    expect(initiationStep(new PaymentProviderError('garde_sortie', 'x', true), 1)).toMatchObject({ outcome: 'indisponible', error: 'garde_sortie' });
    expect(initiationStep(new PaymentProviderError('http_402', 'x', true), 1)).toMatchObject({ outcome: 'refus_sur', http_status: 402, error: null });
    expect(initiationStep(new PaymentProviderError('no_reference', 'x', false), 1)).toMatchObject({ outcome: 'inconnu', error: null });
    expect(initiationStep(new Error('fetch failed'), 1)).toMatchObject({ outcome: 'inconnu', error: 'reseau' });
  });

  it('reportStep ne recopie que les cles du contrat', () => {
    const extra = { name: 'probe', ok: true, outcome: 'accepte' as const, latency_ms: 3, rule_index: 0, error: null, message: 'secret !' };
    expect(reportStep(extra)).toEqual({ name: 'probe', ok: true, outcome: 'accepte', latency_ms: 3, rule_index: 0, error: null });
  });

  it('modeCap : plafond du mode seulement avec une devise', () => {
    expect(modeCap(nokashClient().client)).toMatchObject({ max_amount_minor: 1000, currency: 'XAF' });
    expect(modeCap(nokashClient({ mode: null }).client)).toBeNull();
  });
});
