import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { inspect } from 'node:util';

/**
 * Coffre des secrets d'agregateurs (ADR-017 D1, D2). Sans dependance : node:crypto seul.
 *
 * TROUSSEAU (format publie pour B-03, S-04 et D-01) : fichier JSON monte en lecture seule, designe par
 * PAYMENT_SECRETS_KEYRING_FILE, jamais en base ni dans le depot. Mode 0400 (0440, 0600, 0640 toleres ; refus si le groupe
 * peut ecrire ou si les autres ont un droit). 64 Kio au plus.
 *
 *   { "format": "rf-keyring-v1",
 *     "active": "kek-2026-12",
 *     "keys": [ { "kid": "kek-2026-12", "key": "<32 octets aleatoires en base64 standard, 44 caracteres>" },
 *               { "kid": "kek-2025-12", "key": "..." } ] }
 *
 * - `kid` : /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/ (pas de point : separateur de l'enveloppe), unique ; une meme cle sous deux kid
 *   est refusee. Generation d'une cle : `openssl rand -base64 32`.
 * - `active` : kid qui enveloppe les nouvelles DEK et signe les nouvelles versions. Les autres kid servent a lire.
 * - Rotation : ajouter la nouvelle cle, la rendre active, redemarrer, lancer `secrets-rewrap --apply`, puis retirer
 *   l'ancienne avec `secrets-rewrap --retire <kid>` (refuse tant que secrets + versions > 0 sous ce kid).
 *
 * SECRET STOCKE (colonnes de payment_aggregator_secrets, B-01) : `kid` (texte) + `envelope` (texte ASCII, < 6 Kio) :
 *   rfsb1.<kid>.<iv DEK>.<DEK enveloppee + tag>.<iv valeur>.<chiffre valeur + tag>   (parties binaires en base64url)
 * - une DEK de 256 bits tiree pour chaque valeur ; valeur en AES-256-GCM, IV 96 bits, AAD `aggregator_id|nom|generation` ;
 * - DEK enveloppee en AES-256-GCM par HKDF(KEK, "rf-secret-box/dek-wrap/v1"), AAD `rfsb1|dek|kid|aggregator_id|nom|generation`
 *   (l'ADR demande l'AAD `kid` ; la ligne y est ajoutee : une DEK copiee d'une ligne a l'autre ne s'ouvre pas) ;
 * - la colonne `kid` doit egaler le kid de l'enveloppe (sinon ENVELOPE_INVALID).
 *
 * INTEGRITE DES VERSIONS (payment_aggregator_versions.integrity, integrity_kid) :
 *   integrity = hex(HMAC-SHA256(HKDF(KEK[integrity_kid], "payment-descriptor-v1"), canonicalIntegrityJson(payload)))
 *   avec payload = descriptorIntegrityPayload(...) : agregateur, numero de version, descripteur, mode, params, generations.
 *
 * Aucune erreur ne cite une valeur, une cle ou un chemin de fichier.
 */

export const KEYRING_FILE_ENV = 'PAYMENT_SECRETS_KEYRING_FILE';
export const KEYRING_FORMAT = 'rf-keyring-v1';
export const ENVELOPE_PREFIX = 'rfsb1';
export const DESCRIPTOR_INTEGRITY_PURPOSE = 'payment-descriptor-v1';
export const MAX_SECRET_BYTES = 4096;
const MAX_KEYRING_BYTES = 64 * 1024;
const DEK_WRAP_INFO = 'rf-secret-box/dek-wrap/v1';
/**
 * Usages admis pour le HMAC d'integrite : liste FERMEE. Un usage libre permettrait de deriver une autre cle du trousseau
 * (par exemple DEK_WRAP_INFO, la cle d'enveloppe) et d'en faire un oracle.
 */
export const INTEGRITY_PURPOSES: readonly string[] = Object.freeze([DESCRIPTOR_INTEGRITY_PURPOSE]);

const KID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const KEY_B64 = /^[A-Za-z0-9+/]{43}=$/;
const B64URL = /^[A-Za-z0-9_-]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECRET_NAME = /^[a-z0-9_]{1,40}$/;
const MAX_GENERATION = 2 ** 31 - 1;

export type SecretBoxErrorCode =
  | 'KEYRING_MISSING'
  | 'KEYRING_INVALID'
  | 'KID_UNKNOWN'
  | 'ENVELOPE_INVALID'
  | 'DECRYPT_FAILED'
  | 'REF_INVALID'
  | 'VALUE_INVALID'
  | 'PAYLOAD_INVALID'
  | 'KEY_IN_USE';

const RULES: Partial<Record<SecretBoxErrorCode, string>> = {
  KEYRING_MISSING: 'PAY-AGG-KEYRING',
  KEYRING_INVALID: 'PAY-AGG-KEYRING',
  KID_UNKNOWN: 'PAY-AGG-KEYRING',
  ENVELOPE_INVALID: 'PAY-AGG-SECRET-MISSING',
  DECRYPT_FAILED: 'PAY-AGG-SECRET-MISSING',
  VALUE_INVALID: 'PAY-AGG-SECRET-FORMAT',
};

export class SecretBoxError extends Error {
  /** Regle du contrat (details.rule) quand elle existe : PAY-AGG-KEYRING, PAY-AGG-SECRET-MISSING, PAY-AGG-SECRET-FORMAT. */
  readonly rule: string | null;

  constructor(
    readonly code: SecretBoxErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SecretBoxError';
    this.rule = RULES[code] ?? null;
  }
}

/** Ligne a laquelle un secret est lie (AAD). */
export interface SecretRef {
  aggregatorId: string;
  name: string;
  generation: number;
}

/** Valeurs a stocker : colonnes `kid` et `envelope`. */
export interface SealedSecret {
  kid: string;
  envelope: string;
}

interface KeyMaterial {
  kek: Buffer;
  wrap: Buffer;
  integrity: Map<string, Buffer>;
}

/** Acces au fichier par UN descripteur : le controle (fstat) et la lecture portent sur le meme fichier ouvert. */
export interface KeyringIo {
  platform: NodeJS.Platform;
  open(path: string): number;
  fstat(fd: number): { mode: number; size: number; isFile(): boolean };
  read(fd: number): string;
  close(fd: number): void;
}

const defaultIo: KeyringIo = {
  platform: process.platform,
  open: (p) => openSync(p, 'r'),
  fstat: (fd) => fstatSync(fd),
  read: (fd) => readFileSync(fd, 'utf8'),
  close: (fd) => closeSync(fd),
};

/** Materiel des cles, hors de l'objet Keyring : aucune methode ni propriete publique ne le rend. */
const MATERIAL = new WeakMap<Keyring, Map<string, KeyMaterial>>();

function material(keyring: Keyring, kid: string): KeyMaterial {
  const m = MATERIAL.get(keyring)!.get(kid);
  if (!m) throw new SecretBoxError('KID_UNKNOWN', `cle maitresse ${KID.test(kid) ? kid : '[invalide]'} absente du trousseau`);
  return m;
}

function invalid(message: string): SecretBoxError {
  return new SecretBoxError('KEYRING_INVALID', `trousseau invalide : ${message}`);
}

function ioCode(e: unknown): string {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === 'string' ? c : 'erreur';
}

interface ParsedKeyring {
  active: string;
  keys: Array<{ kid: string; key: string }>;
}

function parseKeyringText(text: string): ParsedKeyring {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // Le message de JSON.parse peut citer un extrait du fichier (donc une cle) : il n'est pas repris.
    throw invalid('JSON illisible');
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('objet attendu');
  const o = raw as Record<string, unknown>;
  if (o.format !== KEYRING_FORMAT) throw invalid(`format attendu ${KEYRING_FORMAT}`);
  if (!Array.isArray(o.keys) || o.keys.length === 0) throw invalid('au moins une cle attendue');
  const keys: Array<{ kid: string; key: string }> = [];
  for (const [i, e] of o.keys.entries()) {
    if (e === null || typeof e !== 'object') throw invalid(`entree ${i} : objet attendu`);
    const { kid, key } = e as Record<string, unknown>;
    if (typeof kid !== 'string' || !KID.test(kid)) throw invalid(`entree ${i} : kid invalide`);
    if (typeof key !== 'string' || !KEY_B64.test(key)) throw invalid(`cle ${kid} : 32 octets en base64 attendus`);
    keys.push({ kid, key });
  }
  if (typeof o.active !== 'string') throw invalid('cle active absente');
  return { active: o.active, keys };
}

/** Cles maitresses chargees. Ne revele jamais une cle (inspect, JSON, toString). */
export class Keyring {
  private constructor(
    readonly activeKid: string,
    keys: Map<string, KeyMaterial>,
  ) {
    MATERIAL.set(this, keys);
  }

  static fromJson(text: string): Keyring {
    const parsed = parseKeyringText(text);
    const keys = new Map<string, KeyMaterial>();
    const seen: Buffer[] = [];
    for (const { kid, key } of parsed.keys) {
      if (keys.has(kid)) throw invalid(`kid ${kid} en double`);
      const kek = Buffer.from(key, 'base64');
      if (kek.every((b) => b === 0)) throw invalid(`cle ${kid} nulle`);
      if (seen.some((s) => timingSafeEqual(s, kek))) throw invalid(`cle ${kid} deja presente sous un autre kid`);
      seen.push(kek);
      keys.set(kid, { kek, wrap: Buffer.from(hkdfSync('sha256', kek, Buffer.alloc(0), DEK_WRAP_INFO, 32)), integrity: new Map() });
    }
    if (!keys.has(parsed.active)) throw invalid('la cle active doit figurer dans le trousseau');
    return new Keyring(parsed.active, keys);
  }

  /** Lit le fichier monte. Absent ou illisible : KEYRING_MISSING ; mal forme ou droits trop larges : KEYRING_INVALID. */
  static fromFile(path: string, io: KeyringIo = defaultIo): Keyring {
    let fd: number;
    try {
      fd = io.open(path);
    } catch (e) {
      throw new SecretBoxError('KEYRING_MISSING', `trousseau introuvable (${ioCode(e)})`);
    }
    try {
      let st: ReturnType<KeyringIo['fstat']>;
      let text: string;
      try {
        st = io.fstat(fd);
        if (st.isFile() && st.size <= MAX_KEYRING_BYTES) text = io.read(fd);
      } catch (e) {
        throw new SecretBoxError('KEYRING_MISSING', `trousseau illisible (${ioCode(e)})`);
      }
      if (!st.isFile()) throw invalid('fichier ordinaire attendu');
      if (st.size > MAX_KEYRING_BYTES) throw invalid('fichier trop gros');
      if (io.platform !== 'win32' && (st.mode & 0o037) !== 0) throw invalid('droits trop larges (0400 attendu)');
      // Le fichier a pu grossir entre fstat et la lecture : la borne s'applique aussi au contenu lu.
      if (Buffer.byteLength(text!, 'utf8') > MAX_KEYRING_BYTES) throw invalid('fichier trop gros');
      return Keyring.fromJson(text!);
    } finally {
      io.close(fd);
    }
  }

  kids(): string[] {
    return [...MATERIAL.get(this)!.keys()].sort();
  }

  has(kid: string): boolean {
    return MATERIAL.get(this)!.has(kid);
  }

  toJSON(): { active: string; kids: string[] } {
    return { active: this.activeKid, kids: this.kids() };
  }

  toString(): string {
    return `Keyring(active=${this.activeKid}, kids=${this.kids().join(',')})`;
  }

  [inspect.custom](): string {
    return this.toString();
  }
}

export function loadKeyringFromEnv(env: NodeJS.ProcessEnv = process.env, io: KeyringIo = defaultIo): Keyring {
  const path = env[KEYRING_FILE_ENV]?.trim();
  if (!path) throw new SecretBoxError('KEYRING_MISSING', `${KEYRING_FILE_ENV} non defini`);
  return Keyring.fromFile(path, io);
}

function checkRef(ref: SecretRef): string {
  if (typeof ref.aggregatorId !== 'string' || !UUID.test(ref.aggregatorId)) throw new SecretBoxError('REF_INVALID', 'aggregator_id : uuid attendu');
  if (typeof ref.name !== 'string' || !SECRET_NAME.test(ref.name)) throw new SecretBoxError('REF_INVALID', 'nom de secret invalide');
  if (!Number.isSafeInteger(ref.generation) || ref.generation < 1 || ref.generation > MAX_GENERATION) {
    throw new SecretBoxError('REF_INVALID', 'generation invalide');
  }
  return `${ref.aggregatorId.toLowerCase()}|${ref.name}|${ref.generation}`;
}

interface ParsedEnvelope {
  kid: string;
  wrapIv: Buffer;
  wrapped: Buffer;
  iv: Buffer;
  ct: Buffer;
}

function badEnvelope(message: string): SecretBoxError {
  return new SecretBoxError('ENVELOPE_INVALID', `enveloppe invalide : ${message}`);
}

function parseEnvelope(sealed: SealedSecret): ParsedEnvelope {
  if (typeof sealed.envelope !== 'string') throw badEnvelope('texte attendu');
  const parts = sealed.envelope.split('.');
  if (parts.length !== 6 || parts[0] !== ENVELOPE_PREFIX) throw badEnvelope('forme');
  const [, kid, ...bin] = parts;
  if (!KID.test(kid)) throw badEnvelope('kid');
  if (kid !== sealed.kid) throw badEnvelope('kid de la ligne different de celui de l enveloppe');
  if (!bin.every((p) => B64URL.test(p))) throw badEnvelope('encodage');
  const [wrapIv, wrapped, iv, ct] = bin.map((p) => Buffer.from(p, 'base64url'));
  if (wrapIv.length !== 12 || wrapped.length !== 48 || iv.length !== 12 || ct.length < 17) throw badEnvelope('longueurs');
  return { kid, wrapIv, wrapped, iv, ct };
}

function gcmEncrypt(key: Buffer, aad: string, plain: Buffer): { iv: Buffer; out: Buffer } {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad, 'utf8'));
  const out = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
  return { iv, out };
}

function gcmDecrypt(key: Buffer, aad: string, iv: Buffer, data: Buffer): Buffer {
  try {
    const d = createDecipheriv('aes-256-gcm', key, iv);
    d.setAAD(Buffer.from(aad, 'utf8'));
    d.setAuthTag(data.subarray(data.length - 16));
    return Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
  } catch {
    // Echec d'authentification GCM : alteration du chiffre, de l'AAD, du kid ou mauvaise cle. Aucun detail utile a fuir.
    throw new SecretBoxError('DECRYPT_FAILED', 'secret indechiffrable (alteration ou mauvaise cle)');
  }
}

const b64u = (b: Buffer) => b.toString('base64url');
const utf8 = new TextDecoder('utf-8', { fatal: true });

/** Chiffrement d'enveloppe et integrite. Une instance par trousseau charge. */
export class SecretBox {
  constructor(readonly keyring: Keyring) {}

  seal(ref: SecretRef, value: string): SealedSecret {
    if (typeof value !== 'string') throw new SecretBoxError('VALUE_INVALID', 'texte attendu');
    const bytes = Buffer.from(value, 'utf8');
    try {
      return this.sealBytes(ref, bytes);
    } finally {
      bytes.fill(0);
    }
  }

  /** Comme seal, sur des octets (les octets non UTF-8 seront refuses a l'ouverture). */
  sealBytes(ref: SecretRef, bytes: Buffer): SealedSecret {
    if (bytes.length === 0) throw new SecretBoxError('VALUE_INVALID', 'valeur vide');
    if (bytes.length > MAX_SECRET_BYTES) throw new SecretBoxError('VALUE_INVALID', `valeur de plus de ${MAX_SECRET_BYTES} octets`);
    const aad = checkRef(ref);
    const dek = randomBytes(32);
    try {
      const value = gcmEncrypt(dek, aad, bytes);
      return this.wrapDek(this.keyring.activeKid, aad, dek, value.iv, value.out);
    } finally {
      dek.fill(0);
    }
  }

  open(ref: SecretRef, sealed: SealedSecret): string {
    const aad = checkRef(ref);
    const env = parseEnvelope(sealed);
    const dek = this.unwrapDek(env, aad);
    let plain: Buffer | undefined;
    try {
      plain = gcmDecrypt(dek, aad, env.iv, env.ct);
      return utf8.decode(plain);
    } catch (e) {
      if (e instanceof SecretBoxError) throw e;
      throw new SecretBoxError('DECRYPT_FAILED', 'secret dechiffre non UTF-8');
    } finally {
      dek.fill(0);
      plain?.fill(0);
    }
  }

  /**
   * Re-enveloppe la DEK sous la cle active. La valeur est d'abord dechiffree pour prouver que la ligne est intacte (une
   * ligne alteree n'est jamais blanchie) ; son chiffre et son IV restent inchanges.
   */
  rewrap(ref: SecretRef, sealed: SealedSecret): SealedSecret {
    const aad = checkRef(ref);
    const env = parseEnvelope(sealed);
    const dek = this.unwrapDek(env, aad);
    try {
      gcmDecrypt(dek, aad, env.iv, env.ct).fill(0);
      return this.wrapDek(this.keyring.activeKid, aad, dek, env.iv, env.ct);
    } finally {
      dek.fill(0);
    }
  }

  sign(payload: unknown, purpose: string = DESCRIPTOR_INTEGRITY_PURPOSE): { integrity: string; integrity_kid: string } {
    const kid = this.keyring.activeKid;
    return { integrity: this.mac(kid, purpose, payload), integrity_kid: kid };
  }

  /** false si le HMAC ne correspond pas ; KID_UNKNOWN si la cle n'est pas chargee (agregateur indisponible). */
  verify(payload: unknown, integrity: string, integrityKid: string, purpose: string = DESCRIPTOR_INTEGRITY_PURPOSE): boolean {
    const expected = Buffer.from(this.mac(integrityKid, purpose, payload), 'hex');
    if (typeof integrity !== 'string' || !/^[0-9a-f]{64}$/.test(integrity)) return false;
    return timingSafeEqual(expected, Buffer.from(integrity, 'hex'));
  }

  private mac(kid: string, purpose: string, payload: unknown): string {
    if (!INTEGRITY_PURPOSES.includes(purpose)) throw new SecretBoxError('PAYLOAD_INVALID', 'usage du HMAC non admis');
    const m = material(this.keyring, kid);
    let key = m.integrity.get(purpose);
    if (!key) {
      key = Buffer.from(hkdfSync('sha256', m.kek, Buffer.alloc(0), purpose, 32));
      m.integrity.set(purpose, key);
    }
    return createHmac('sha256', key).update(canonicalIntegrityJson(payload), 'utf8').digest('hex');
  }

  private wrapDek(kid: string, valueAad: string, dek: Buffer, iv: Buffer, ct: Buffer): SealedSecret {
    const w = gcmEncrypt(material(this.keyring, kid).wrap, `${ENVELOPE_PREFIX}|dek|${kid}|${valueAad}`, dek);
    return { kid, envelope: [ENVELOPE_PREFIX, kid, b64u(w.iv), b64u(w.out), b64u(iv), b64u(ct)].join('.') };
  }

  private unwrapDek(env: ParsedEnvelope, valueAad: string): Buffer {
    const wrap = material(this.keyring, env.kid).wrap;
    return gcmDecrypt(wrap, `${ENVELOPE_PREFIX}|dek|${env.kid}|${valueAad}`, env.wrapIv, env.wrapped);
  }
}

function badPayload(message: string): SecretBoxError {
  return new SecretBoxError('PAYLOAD_INVALID', `contenu signe invalide : ${message}`);
}

/**
 * JSON canonique strict pour le HMAC : cles triees, sans espace ; refuse ce que JSON ne represente pas fidelement
 * (nombre non fini, undefined dans un tableau, bigint, fonction, symbole, objet non simple comme Date ou Buffer).
 * Une cle d'objet a valeur undefined est omise (comme apres un aller-retour par jsonb).
 */
export function canonicalIntegrityJson(v: unknown): string {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'string':
      return JSON.stringify(v);
    case 'boolean':
      return v ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(v)) throw badPayload('nombre non fini');
      return JSON.stringify(v);
    case 'object': {
      if (Array.isArray(v)) {
        return `[${v
          .map((x) => {
            if (x === undefined) throw badPayload('undefined dans un tableau');
            return canonicalIntegrityJson(x);
          })
          .join(',')}]`;
      }
      const proto = Object.getPrototypeOf(v) as unknown;
      if (proto !== Object.prototype && proto !== null) throw badPayload('objet non simple');
      const o = v as Record<string, unknown>;
      return `{${Object.keys(o)
        .filter((key) => o[key] !== undefined)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${canonicalIntegrityJson(o[key])}`)
        .join(',')}}`;
    }
    default:
      throw badPayload(`type ${typeof v}`);
  }
}

export interface DescriptorIntegrityInput {
  aggregatorId: string;
  version: number;
  descriptor: unknown;
  mode: string;
  params: unknown;
  /** Generation de chaque secret reference par la version (nom -> generation). */
  secretGenerations: Record<string, number>;
}

/**
 * Contenu signe d'une version (ADR-017 D1). Seule forme admise par B-03 et `secrets-rewrap` : l'agregateur et le numero de
 * version y figurent, une version copiee sur une autre ligne ne verifie donc pas.
 */
export function descriptorIntegrityPayload(i: DescriptorIntegrityInput): Record<string, unknown> {
  if (typeof i.aggregatorId !== 'string' || !UUID.test(i.aggregatorId)) throw new SecretBoxError('REF_INVALID', 'aggregator_id : uuid attendu');
  if (!Number.isSafeInteger(i.version) || i.version < 1) throw new SecretBoxError('REF_INVALID', 'numero de version invalide');
  const secrets: Record<string, number> = {};
  for (const [name, gen] of Object.entries(i.secretGenerations)) {
    checkRef({ aggregatorId: i.aggregatorId, name, generation: gen });
    secrets[name] = gen;
  }
  return {
    format: DESCRIPTOR_INTEGRITY_PURPOSE,
    aggregator_id: i.aggregatorId.toLowerCase(),
    version: i.version,
    descriptor: i.descriptor,
    mode: i.mode,
    params: i.params,
    secrets,
  };
}

/** Une ligne de `GET /v1/admin/payment-secrets/keyring` (KeyringView du contrat). */
export interface KeyringKeyView {
  kid: string;
  loaded: boolean;
  secrets: number;
  versions: number;
  removable: boolean;
}

export interface KeyringView {
  active_kid: string | null;
  keys: KeyringKeyView[];
}

/** Usage d'un kid : nombre de DEK enveloppees (secrets, supprimes compris) et de versions signees (integrity_kid). */
export interface KeyringUsage {
  kid: string;
  secrets: number;
  versions: number;
}

/** Vue du trousseau : une cle n'est retirable que si elle est chargee, non active, et que secrets + versions = 0. */
export function keyringView(keyring: Keyring | null, usage: readonly KeyringUsage[]): KeyringView {
  const counts = new Map<string, { secrets: number; versions: number }>();
  for (const kid of keyring?.kids() ?? []) counts.set(kid, { secrets: 0, versions: 0 });
  for (const u of usage) {
    const c = counts.get(u.kid) ?? { secrets: 0, versions: 0 };
    c.secrets += u.secrets;
    c.versions += u.versions;
    counts.set(u.kid, c);
  }
  const active = keyring?.activeKid ?? null;
  return {
    active_kid: active,
    keys: [...counts.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([kid, c]) => {
        const loaded = keyring?.has(kid) ?? false;
        return { kid, loaded, secrets: c.secrets, versions: c.versions, removable: loaded && kid !== active && c.secrets + c.versions === 0 };
      }),
  };
}

/**
 * Texte du trousseau sans la cle `kid`. Refuse (KEY_IN_USE) la cle active et toute cle dont la vue ne dit pas qu'elle est
 * retirable. Le texte rendu contient des cles : a ecrire en 0400, jamais a journaliser.
 */
export function keyringWithout(keyringText: string, kid: string, view: KeyringView): string {
  const parsed = parseKeyringText(keyringText);
  if (!parsed.keys.some((x) => x.kid === kid)) throw new SecretBoxError('KID_UNKNOWN', `cle ${KID.test(kid) ? kid : '[invalide]'} absente du trousseau`);
  if (kid === parsed.active) throw new SecretBoxError('KEY_IN_USE', `cle ${kid} active : en rendre une autre active d'abord`);
  const v = view.keys.find((x) => x.kid === kid);
  if (!v?.removable) {
    throw new SecretBoxError('KEY_IN_USE', `cle ${kid} encore utilisee : ${v?.secrets ?? '?'} secret(s), ${v?.versions ?? '?'} version(s) ; lancer secrets-rewrap --apply`);
  }
  return `${JSON.stringify({ format: KEYRING_FORMAT, active: parsed.active, keys: parsed.keys.filter((x) => x.kid !== kid) }, null, 2)}\n`;
}

export interface StoredSecret {
  id: string;
  ref: SecretRef;
  sealed: SealedSecret;
}

export interface StoredVersion {
  id: string;
  /** descriptorIntegrityPayload(...) reconstruit depuis la ligne. */
  payload: unknown;
  integrity: string;
  integrity_kid: string;
}

export type RewrapFailureCode = SecretBoxErrorCode | 'INTEGRITY_FAILED';

export interface RewrapReport {
  secrets: { rewrapped: number; unchanged: number; failed: Array<{ id: string; code: RewrapFailureCode }> };
  versions: { resigned: number; unchanged: number; failed: Array<{ id: string; code: RewrapFailureCode }> };
}

export interface RewrapResult {
  secretUpdates: Array<{ id: string; sealed: SealedSecret }>;
  versionUpdates: Array<{ id: string; integrity: string; integrity_kid: string }>;
  report: RewrapReport;
}

/**
 * Calcule la rotation (`secrets-rewrap`) : DEK re-enveloppees et HMAC recalcules sous la cle active. Les lignes deja sous la
 * cle active sont laissees ; une ligne alteree ou sous une cle absente est signalee et jamais reecrite. Pur : l'appelant
 * ecrit les mises a jour dans une transaction.
 */
export function rewrapBatch(box: SecretBox, secrets: readonly StoredSecret[], versions: readonly StoredVersion[]): RewrapResult {
  const active = box.keyring.activeKid;
  const res: RewrapResult = {
    secretUpdates: [],
    versionUpdates: [],
    report: { secrets: { rewrapped: 0, unchanged: 0, failed: [] }, versions: { resigned: 0, unchanged: 0, failed: [] } },
  };
  for (const s of secrets) {
    if (s.sealed.kid === active) {
      res.report.secrets.unchanged++;
      continue;
    }
    try {
      res.secretUpdates.push({ id: s.id, sealed: box.rewrap(s.ref, s.sealed) });
      res.report.secrets.rewrapped++;
    } catch (e) {
      if (!(e instanceof SecretBoxError)) throw e;
      res.report.secrets.failed.push({ id: s.id, code: e.code });
    }
  }
  for (const v of versions) {
    if (v.integrity_kid === active) {
      res.report.versions.unchanged++;
      continue;
    }
    try {
      if (!box.verify(v.payload, v.integrity, v.integrity_kid)) {
        res.report.versions.failed.push({ id: v.id, code: 'INTEGRITY_FAILED' });
        continue;
      }
      const s = box.sign(v.payload);
      res.versionUpdates.push({ id: v.id, ...s });
      res.report.versions.resigned++;
    } catch (e) {
      if (!(e instanceof SecretBoxError)) throw e;
      res.report.versions.failed.push({ id: v.id, code: e.code });
    }
  }
  return res;
}
