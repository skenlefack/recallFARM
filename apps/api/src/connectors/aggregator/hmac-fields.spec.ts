/**
 * I-03 (ADR-017 D8 X2, R5) : signature des rappels en chaine de champs (modele NOKASH), 100 % des branches.
 * Le rappel signe reel n'a pas ete capture (Q-PAY-21) : le corps est construit d'apres le modele, la cle est FICTIVE.
 */
import { createHmac } from 'crypto';
import { loadModel } from '../../../test/fixtures/nokash/kit';
import type { HmacFieldsAuth } from './descriptor.types';
import { coversMethod, dedupeKey, readSignatureHeader, signedChain, verifyHmacFields } from './hmac-fields';
import { parseStrictJson } from './strict-json';

const AUTH = loadModel().descriptor.inbound_auth as HmacFieldsAuth;
const KEY = 'isk-FICTIVE+key/with=odd&chars_000111222333';
const sign = (chain: string, key = KEY, algo = 'sha256', enc: 'hex' | 'base64' = 'hex') => createHmac(algo, key).update(chain).digest(enc);
const MOMO = '{"id":"NK-77","amount":200,"orderId":"0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f","status":"SUCCESS","phone":"237690000001"}';
const CARD = '{"id":"NK-78","amount":200,"orderId":"0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f","status":"SUCCESS","user_name":"Helene N Guessan"}';

describe('signedChain : valeurs telles que recues', () => {
  it('nombre = son litteral, absent = missing ("null")', () => {
    const root = parseStrictJson(MOMO);
    expect(signedChain(AUTH, AUTH.variants[0], root)).toBe('NK-77:200:0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f:SUCCESS:237690000001');
    expect(signedChain(AUTH, AUTH.variants[1], root)).toBe('NK-77:200:0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f:SUCCESS:null');
    expect(signedChain(AUTH, AUTH.variants[0], parseStrictJson('{"id":"x","amount":200.0}'))).toBe('x:200.0:null:null:null');
    expect(signedChain({ ...AUTH, separator: undefined, missing: undefined }, AUTH.variants[0], parseStrictJson('{}'))).toBe('null:null:null:null:null');
    expect(signedChain(AUTH, AUTH.variants[0], parseStrictJson('{}'), '1700000000')).toBe('1700000000:null:null:null:null:null');
  });
});

describe('readSignatureHeader', () => {
  it('paires t=...,s=... ; valeur nue ; en-tete repete ou ambigu refuse', () => {
    expect(readSignatureHeader(AUTH, { 'hmac-signature': 't=1700000000, s=ab' })).toEqual({ signature: 'ab' });
    expect(readSignatureHeader(AUTH, { 'hmac-signature': 's=ab,junk,=x' })).toEqual({ signature: 'ab' });
    expect(readSignatureHeader(AUTH, { 'hmac-signature': 's=ab,s=cd' })).toBeNull();
    expect(readSignatureHeader(AUTH, { 'hmac-signature': 't=1' })).toBeNull();
    expect(readSignatureHeader(AUTH, { 'hmac-signature': ['s=a', 's=b'] })).toBeNull();
    expect(readSignatureHeader(AUTH, {})).toBeNull();
    expect(readSignatureHeader(AUTH, { 'hmac-signature': '' })).toBeNull();
    const bare: HmacFieldsAuth = { ...AUTH, header_pairs: undefined };
    expect(readSignatureHeader(bare, { 'hmac-signature': ' ab ' })).toEqual({ signature: 'ab' });
    const defaults: HmacFieldsAuth = { ...AUTH, header_pairs: { signature_key: 'sig' } };
    expect(readSignatureHeader(defaults, { 'hmac-signature': 'sig=ab' })).toEqual({ signature: 'ab' });
  });

  it('horodatage signe : lu seulement si timestamp_signed', () => {
    const ts: HmacFieldsAuth = { ...AUTH, header_pairs: { ...AUTH.header_pairs!, timestamp_signed: true } };
    expect(readSignatureHeader(ts, { 'hmac-signature': 't=17,s=ab' })).toEqual({ signature: 'ab', timestamp: '17' });
    expect(readSignatureHeader(ts, { 'hmac-signature': 's=ab' })).toBeNull();
    expect(readSignatureHeader({ ...ts, header_pairs: { signature_key: 's', timestamp_signed: true } }, { 'hmac-signature': 't=17,s=ab' })).toBeNull();
  });
});

describe('verifyHmacFields : variantes en temps constant', () => {
  const header = (s: string) => ({ 'hmac-signature': `t=1700000000,s=${s}` });

  it('mobile money signe : variante mobile_money retenue, couvre orange_money et mtn_momo, pas carte', () => {
    const root = parseStrictJson(MOMO);
    const r = verifyHmacFields(AUTH, KEY, header(sign('NK-77:200:0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f:SUCCESS:237690000001')), root);
    expect(r.ok).toBe(true);
    expect(r.variants.map((v) => v.name)).toEqual(['mobile_money']);
    expect(coversMethod(r.variants, 'mtn_momo')).toBe(true);
    expect(coversMethod(r.variants, 'carte')).toBe(false);
  });

  it('carte signee : variante carte ; hex en majuscules admis', () => {
    const root = parseStrictJson(CARD);
    const s = sign('NK-78:200:0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f:SUCCESS:Helene N Guessan').toUpperCase();
    const r = verifyHmacFields(AUTH, KEY, header(s), root);
    expect(r.variants.map((v) => v.name)).toEqual(['carte']);
    expect(coversMethod(r.variants, 'carte')).toBe(true);
  });

  it('statut modifie, mauvaise cle, signature mal formee ou de mauvaise longueur : refus', () => {
    const good = sign('NK-77:200:0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f:SUCCESS:237690000001');
    const tampered = parseStrictJson(MOMO.replace('SUCCESS', 'FAILED'));
    expect(verifyHmacFields(AUTH, KEY, header(good), tampered)).toEqual({ ok: false, reason: 'signature', variants: [] });
    const root = parseStrictJson(MOMO);
    expect(verifyHmacFields(AUTH, 'autre-cle-0123456789abcdef', header(good), root).ok).toBe(false);
    expect(verifyHmacFields(AUTH, KEY, header('zz' + good.slice(2)), root).reason).toBe('signature');
    expect(verifyHmacFields(AUTH, KEY, header(good.slice(2)), root).reason).toBe('signature');
    expect(verifyHmacFields(AUTH, KEY, {}, root).reason).toBe('header');
  });

  it('base64 (std et url) et sha512', () => {
    const b64: HmacFieldsAuth = { ...AUTH, encoding: 'base64', algo: 'sha512' };
    const root = parseStrictJson(MOMO);
    const chain = 'NK-77:200:0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f:SUCCESS:237690000001';
    const s = sign(chain, KEY, 'sha512', 'base64');
    expect(verifyHmacFields(b64, KEY, header(s), root).ok).toBe(true);
    expect(verifyHmacFields(b64, KEY, header(s.replace(/\+/g, '-').replace(/\//g, '_')), root).ok).toBe(true);
    expect(verifyHmacFields(b64, KEY, header('***'), root).ok).toBe(false);
  });

  it('horodatage signe : dans la tolerance seulement', () => {
    const ts: HmacFieldsAuth = { ...AUTH, tolerance_s: 60, header_pairs: { ...AUTH.header_pairs!, timestamp_signed: true } };
    const root = parseStrictJson(MOMO);
    const chain = '1700000000:NK-77:200:0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f:SUCCESS:237690000001';
    expect(verifyHmacFields(ts, KEY, header(sign(chain)), root, 1_700_000_030_000).ok).toBe(true);
    expect(verifyHmacFields(ts, KEY, header(sign(chain)), root, 1_700_000_100_000).reason).toBe('timestamp');
    expect(verifyHmacFields(ts, KEY, { 'hmac-signature': 't=hier,s=ab' }, root).reason).toBe('timestamp');
    expect(verifyHmacFields({ ...ts, tolerance_s: undefined }, KEY, header(sign(chain)), root, 1_700_000_200_000).ok).toBe(true);
  });

  it('encodage par defaut : hex', () => {
    const root = parseStrictJson(MOMO);
    const s = sign('NK-77:200:0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f:SUCCESS:237690000001');
    expect(verifyHmacFields({ ...AUTH, encoding: undefined }, KEY, header(s), root).ok).toBe(true);
  });

  it('variante sans methods : couvre tout', () => {
    expect(coversMethod([{ name: 'tout', fields: ['id'] }], 'carte')).toBe(true);
  });
});

describe('dedupeKey', () => {
  it('meme (id, status) : meme cle ; autre statut : autre cle ; sans dedupe : null', () => {
    const a = dedupeKey(['id', 'status'], parseStrictJson(MOMO));
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(dedupeKey(['id', 'status'], parseStrictJson(MOMO.replace('237690000001', '237699999999')))).toBe(a);
    expect(dedupeKey(['id', 'status'], parseStrictJson(MOMO.replace('SUCCESS', 'FAILED')))).not.toBe(a);
    expect(dedupeKey(['absent'], parseStrictJson('{}'))).toMatch(/^[0-9a-f]{64}$/);
    expect(dedupeKey(undefined, parseStrictJson('{}'))).toBeNull();
    expect(dedupeKey([], parseStrictJson('{}'))).toBeNull();
  });
});
