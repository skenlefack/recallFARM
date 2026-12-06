// ADR-020 P et H : liste embarquee des mots de passe courants (docs/contracts/mots-de-passe-courants.json), oracle de la politique
// (lib/password-policy.mjs) et preuve que les parametres scrypt du contrat tournent sous Node 22 avec le format versionne
// (lib/scrypt-format.mjs). BE-MDP-02 rejoue ces memes cas contre apps/api (copie de la liste + test d'egalite).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readJson } from '../payment-aggregators/lib/schema-validator.mjs';
import { codePoints, refusal } from './lib/password-policy.mjs';
import { hash, needsRehash, parse, verify } from './lib/scrypt-format.mjs';

const F = readJson('docs/contracts/auth-mot-de-passe.openapi.json');
const L = readJson('docs/contracts/mots-de-passe-courants.json');
const POLICY = F['x-password-policy'];
const HASH = F['x-password-hashing'];
const DENY = new Set(L.entries);
const ctx = (over = {}) => ({ min: POLICY.min_length, max: POLICY.max_length, maxBytes: POLICY.max_bytes, denylist: DENY, phone: null, email: null, ...over });

test('liste : versionnee, au moins 100 entrees, uniques, triees, minuscules NFKC, 8 a 128 caracteres, sans espace en bord', () => {
  assert.match(L.version, /^\d+\.\d+\.\d+$/);
  assert.ok(L.entries.length >= 100, `${L.entries.length} entrees`);
  assert.equal(new Set(L.entries).size, L.entries.length, 'doublons');
  assert.deepEqual([...L.entries].sort(), L.entries, 'triee (relecture et diff faciles)');
  for (const e of L.entries) {
    assert.equal(e, e.normalize('NFKC').toLowerCase(), e);
    assert.equal(e, e.trim(), e);
    const n = codePoints(e);
    assert.ok(n >= POLICY.min_length && n <= POLICY.max_length, `${e} : plus court que le minimum, inutile (refuse de toute facon)`);
  }
});

test('liste : couvre les suites, claviers AZERTY et QWERTY, le francais courant et le nom du produit', () => {
  for (const e of ['12345678', '123456789', 'azerty123', 'azertyuiop', 'qwerty123', 'password', 'motdepasse', 'bienvenue', 'recallfarm', 'iloveyou', 'jetaime123']) {
    assert.ok(DENY.has(e), e);
  }
});

test('liste : aucun nom de pays ni de ville (un ajout propre a un pays viendra d un pack, jamais du code)', () => {
  for (const e of L.entries) assert.doesNotMatch(e, /cameroun|douala|yaounde|abidjan|dakar|senegal|benin|togo|gabon|congo|mali|burkina|niger|guinee|tchad/, e);
});

test('oracle de politique : longueur, liste, identifiants, unicode ; aucune regle de composition', () => {
  assert.equal(refusal('court', ctx()), 'too_short');
  assert.equal(refusal('1234567', ctx()), 'too_short');
  assert.equal(refusal('p'.repeat(129), ctx()), 'too_long');
  assert.equal(refusal('é'.repeat(128), ctx()), null, '128 points de code accentues : admis (256 octets)');
  assert.equal(refusal('Azerty123', ctx()), 'too_common', 'comparaison en minuscules');
  assert.equal(refusal('ＡＺＥＲＴＹ１２３', ctx()), 'too_common', 'pleine chasse ramenee par NFKC');
  assert.equal(refusal('+237690000001', ctx({ phone: '+237690000001' })), 'contains_identifier');
  assert.equal(refusal('237690000001', ctx({ phone: '+237690000001' })), 'contains_identifier');
  assert.equal(refusal('Awa.Eleveuse', ctx({ email: 'awa.eleveuse@example.org' })), 'contains_identifier');
  assert.equal(refusal('abcdefghij', ctx({ email: 'abc@example.org' })), null, 'partie locale de moins de 4 caracteres : pas comparee');
  assert.equal(refusal('cheval bleu du nord', ctx()), null, 'phrase en minuscules avec espaces : admise');
  assert.equal(refusal('aaaabbbb9', ctx()), null, 'aucune exigence de majuscule ni de symbole');
  assert.equal(refusal(' espace en bord ', ctx()), null, 'rien n est nettoye');
  // Deux saisies du meme mot (e compose / e + accent combinant) donnent le meme mot de passe apres NFKC.
  assert.equal('déjà vu ici'.normalize('NFKC'), 'déjà vu ici'.normalize('NFKC'));
});

test('hachage : les parametres du contrat tournent sous Node (maxmem), format relu, verification, re-hachage', async () => {
  const t0 = process.hrtime.bigint();
  const stored = await hash('cheval bleu du nord', HASH);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.match(stored, new RegExp(HASH.format_pattern));
  const p = parse(stored);
  assert.equal(p.ln, HASH.ln);
  assert.equal(p.salt.length, HASH.salt_bytes);
  assert.equal(p.key.length, HASH.key_bytes);
  assert.equal(await verify('cheval bleu du nord', stored, HASH.maxmem_bytes), true);
  assert.equal(await verify('déjà vu ici', await hash('déjà vu ici', HASH), HASH.maxmem_bytes), true, 'NFKC avant le hachage');
  assert.equal(await verify('cheval bleu du sud', stored, HASH.maxmem_bytes), false);
  assert.equal(await verify('cheval bleu du nord', '$argon2id$v=19$m=65536,t=3,p=4$x$y', HASH.maxmem_bytes), false, 'format inconnu : refuse, jamais une exception');
  assert.notEqual(await hash('cheval bleu du nord', HASH), stored, 'sel par mot de passe');
  assert.equal(needsRehash(stored, HASH), false);
  assert.equal(needsRehash(stored, { ...HASH, ln: HASH.ln + 1 }), true, 'parametres changes : re-hacher a la connexion');
  // Indicatif : la mesure qui fait foi est celle du serveur de production (BE-MDP-02).
  process.stdout.write(`# scrypt ln=${HASH.ln} r=${HASH.r} p=${HASH.p} : ${ms.toFixed(0)} ms sur cette machine\n`);
  await assert.rejects(
    () => hash('x'.repeat(8), { ...HASH, maxmem_bytes: 32 * 2 ** 20 }),
    /memory|maxmem|limit/i,
    'avec le maxmem par defaut de Node (32 Mio), N=2^15 r=8 echoue : maxmem doit etre explicite',
  );
});
