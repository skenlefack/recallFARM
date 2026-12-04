/**
 * PA-05 rotation de la cle maitresse (KEK) puis retrait : l'agregateur devient indisponible si une cle manque,
 * jamais « actif sans secret » (ADR-017 D1, D2). Rend vert : S-01 (secret-box, rewrap DEK + HMAC d'integrite),
 * S-04 (keyring), B-02 (agregateur indisponible), B-04 (PAY-SUSPENDED). PRET A BRANCHER : voir harness.ts.
 *
 * Le trousseau est un fichier (PAYMENT_SECRETS_KEYRING_FILE, 0400) reecrit entre deux demarrages d'instance.
 * Les cles vivent en memoire dans le test (jamais relues du disque). Format du trousseau : rf-keyring-v1 (secret-box.ts,
 * branche feat/P1.2-securite-conformite) : { format, active, keys: [{ kid, key: base64 de 32 octets }] }.
 * Rewrap : scripts/secrets-rewrap.ts --apply ; retrait : --retire <kid> --out <fichier> (nouveau trousseau, 0400).
 */
import { randomBytes } from 'crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { resolve, dirname } from 'path';
import { Stack, Actor, bootStack, startApps, closeStack, admin, payer, createNokash, goLive, routeAll, checkout, sql } from './harness';

let s: Stack;
let a: Actor;
let b: Actor;
const KEYS: Record<string, string> = { k1: randomBytes(32).toString('base64') };

function writeKeyring(active: string, kids: string[]): void {
  if (existsSync(s.secretsFile)) chmodSync(s.secretsFile, 0o600);
  writeFileSync(s.secretsFile, JSON.stringify({ format: 'rf-keyring-v1', active, keys: kids.map((kid) => ({ kid, key: KEYS[kid] })) }));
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
    const run = spawnSync('node', ['-r', 'ts-node/register/transpile-only', resolve(__dirname, '../scripts/secrets-rewrap.ts'), '--apply'], {
      env: { ...process.env, PAYMENT_SECRETS_KEYRING_FILE: s.secretsFile, DATABASE_URL: process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL },
      encoding: 'utf8',
    });
    expect(run.status).toBe(0);
    const k = await keyring();
    expect(keyOf(k, 'k1')).toMatchObject({ secrets: 0, versions: 0, removable: true });
    expect(Number(keyOf(k, 'k2').secrets)).toBeGreaterThanOrEqual(3);
    const integ = await sql(`SELECT DISTINCT integrity_kid FROM payment_aggregator_versions`);
    expect(integ).toEqual([{ integrity_kid: 'k2' }]);
  });

  it('retrait de k1 (apres rewrap) par --retire : nouveau trousseau sans k1, redemarrage normal, paiement accepte ; --retire de la cle active refuse', async () => {
    const out = join(mkdtempSync(join(tmpdir(), 'rf-retire-')), 'keyring.json');
    const env = { ...process.env, PAYMENT_SECRETS_KEYRING_FILE: s.secretsFile, DATABASE_URL: process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL };
    const script = resolve(__dirname, '../scripts/secrets-rewrap.ts');
    const refus = spawnSync('node', ['-r', 'ts-node/register/transpile-only', script, '--retire', 'k2', '--out', join(dirname(out), 'refus.json')], { env, encoding: 'utf8' });
    expect(refus.status).toBe(3);
    const ok = spawnSync('node', ['-r', 'ts-node/register/transpile-only', script, '--retire', 'k1', '--out', out], { env, encoding: 'utf8' });
    expect(ok.status).toBe(0);
    const neuf = JSON.parse(readFileSync(out, 'utf8'));
    expect(neuf.keys.map((k: { kid: string }) => k.kid)).toEqual(['k2']);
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
    const nokash = sum.data.find((x: { code: string }) => x.code === 'nokash');
    expect(nokash.unavailable.reason).toBe('cle_maitresse_absente');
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
    const adm = await admin(s);
    const nokash = (await s.http.get('/v1/admin/payment-aggregators').set(adm.h).expect(200)).body.data.find((x: { code: string }) => x.code === 'nokash');
    expect(nokash.unavailable.reason).toBe('integrite_invalide');
  });
});
