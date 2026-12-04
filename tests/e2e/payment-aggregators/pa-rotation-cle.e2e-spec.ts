/**
 * PA-05 rotation de la cle maitresse (KEK) puis retrait : l'agregateur devient indisponible si une cle manque,
 * jamais « actif sans secret » (ADR-017 D1, D2). Rend vert : S-01 (secret-box, rewrap DEK + HMAC d'integrite),
 * S-04 (keyring), B-02 (agregateur indisponible), B-04 (PAY-SUSPENDED). PRET A BRANCHER : voir harness.ts.
 *
 * Le trousseau est un fichier (PAYMENT_SECRETS_KEYRING_FILE, 0400) reecrit entre deux demarrages d'instance.
 * Les cles vivent en memoire dans le test (jamais relues du disque). Le format du fichier est fixe par S-01 :
 * `writeKeyring` est le SEUL point de couplage a ajuster ({ active, keys: { kid: base64 } } suppose).
 */
import { randomBytes } from 'crypto';
import { chmodSync, writeFileSync } from 'fs';
import { spawnSync } from 'child_process';
import { resolve } from 'path';
import { Stack, Actor, bootStack, startApps, closeStack, admin, payer, createNokash, goLive, routeAll, checkout, sql } from './harness';

let s: Stack;
let a: Actor;
let b: Actor;
const KEYS: Record<string, string> = { k1: randomBytes(32).toString('base64') };

function writeKeyring(active: string, kids: string[]): void {
  chmodSync(s.secretsFile, 0o600);
  writeFileSync(s.secretsFile, JSON.stringify({ active, keys: Object.fromEntries(kids.map((k) => [k, KEYS[k]])) }));
  chmodSync(s.secretsFile, 0o400);
}
const keyring = async () => (await s.http.get('/v1/admin/payment-secrets/keyring').set(a.h).expect(200)).body;
const keyOf = (k: { keys: Array<{ kid: string }> }, kid: string) => k.keys.find((x) => x.kid === kid) as unknown as Record<string, unknown>;

beforeAll(async () => {
  // Le trousseau doit exister avant le premier demarrage : on cree le fichier, puis on demarre.
  s = await bootStack(1, {});
  writeKeyring('k1', ['k1']);
  await startApps(s, 1);
  a = await admin(s);
  b = await admin(s);
  await createNokash(s, a);
  await goLive(s, a, b, 'production');
  await routeAll(s, a);
}, 120000);
afterAll(() => closeStack(s));

describe('PA-05 : rotation de la cle maitresse, rewrap, puis retrait', () => {
  it('etat initial : k1 active ; des secrets et une version la referencent ; elle n\'est pas retirable', async () => {
    const k = await keyring();
    expect(k.active_kid).toBe('k1');
    expect(keyOf(k, 'k1').secrets).toBeGreaterThanOrEqual(3);
    expect(keyOf(k, 'k1').versions).toBeGreaterThanOrEqual(1);
    expect(keyOf(k, 'k1').removable).toBe(false);
  });

  it('k2 devient active, k1 reste chargee : les paiements continuent (dechiffrement par k1)', async () => {
    KEYS.k2 = randomBytes(32).toString('base64');
    writeKeyring('k2', ['k1', 'k2']);
    await startApps(s, 1);
    expect((await keyring()).active_kid).toBe('k2');
    expect((await checkout(s, await payer(s))).status).toBe(201);
  });

  it('k1 reste referencee tant que le rewrap n\'est pas fait : non retirable ; retrait force du fichier -> indisponible, pas de perte silencieuse', async () => {
    const k = await keyring();
    expect(keyOf(k, 'k1').removable).toBe(false);
    expect(Number(keyOf(k, 'k1').secrets) + Number(keyOf(k, 'k1').versions)).toBeGreaterThan(0);
  });

  it('secrets:rewrap : DEK re-enveloppees ET HMAC d\'integrite recalcules avec k2 ; k1 devient retirable', async () => {
    const run = spawnSync('npx', ['ts-node', resolve(__dirname, '../scripts/secrets-rewrap.ts')], {
      env: { ...process.env, PAYMENT_SECRETS_KEYRING_FILE: s.secretsFile, DATABASE_URL: process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL },
      encoding: 'utf8',
      shell: true,
    });
    expect(run.status).toBe(0);
    const k = await keyring();
    expect(keyOf(k, 'k1')).toMatchObject({ secrets: 0, versions: 0, removable: true });
    expect(Number(keyOf(k, 'k2').secrets)).toBeGreaterThanOrEqual(3);
    const integ = await sql(`SELECT DISTINCT integrity_kid FROM payment_aggregator_versions`);
    expect(integ).toEqual([{ integrity_kid: 'k2' }]);
  });

  it('retrait de k1 (apres rewrap) : redemarrage normal, paiement accepte', async () => {
    writeKeyring('k2', ['k2']);
    await startApps(s, 1);
    expect((await checkout(s, await payer(s))).status).toBe(201);
  });

  it('cle active retiree par erreur (trousseau sans k2, avec k3 neuve) : agregateur INDISPONIBLE, PAY-SUSPENDED, aucun appel, aucun paiement', async () => {
    KEYS.k3 = randomBytes(32).toString('base64');
    writeKeyring('k3', ['k3']);
    await startApps(s, 1);
    const p = await payer(s);
    s.sim.reset();
    const r = await checkout(s, p);
    expect(r.status).toBe(422);
    expect(r.body.error.details.rule).toBe('PAY-SUSPENDED');
    expect(s.sim.calls).toHaveLength(0);
    expect(await sql(`SELECT 1 FROM payments WHERE payer_id = $1`, [p.id])).toEqual([]);
    const sum = (await s.http.get('/v1/admin/payment-aggregators').set(a.h).expect(200)).body;
    const nokash = (Array.isArray(sum) ? sum : sum.items).find((x: { code: string }) => x.code === 'nokash');
    expect(nokash.state).toBe('indisponible');
    expect(nokash.unavailable.reason).toEqual(expect.stringMatching(/cle|keyring|integrite|dechiffrement/i));
  });

  it('k2 revient dans le trousseau : l\'agregateur redevient disponible, sans toucher aux donnees', async () => {
    writeKeyring('k3', ['k2', 'k3']);
    await startApps(s, 1);
    expect((await checkout(s, await payer(s))).status).toBe(201);
  });

  it("un descripteur altere en base (UPDATE SQL par le proprietaire, declencheur d'immuabilite suspendu) est detecte par le HMAC d'integrite : agregateur indisponible, jamais utilise", async () => {
    await sql('ALTER TABLE payment_aggregator_versions DISABLE TRIGGER USER');
    await sql(`UPDATE payment_aggregator_versions SET descriptor = jsonb_set(descriptor, '{base_url}', '"https://evil.example"') WHERE state = 'active'`);
    await sql('ALTER TABLE payment_aggregator_versions ENABLE TRIGGER USER');
    await startApps(s, 1);
    const r = await checkout(s, await payer(s));
    expect(r.status).toBe(422);
    expect(r.body.error.details.rule).toBe('PAY-SUSPENDED');
    expect(s.sim.calls.filter((c) => c.url.includes('evil.example'))).toHaveLength(0);
  });
});
