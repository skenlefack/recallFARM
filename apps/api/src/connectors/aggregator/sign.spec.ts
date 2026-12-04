/**
 * I-02 (ADR-017 D8 X1, N1) : signature sortante sur le corps rendu, `missing` et `empty` explicites, 100 % des branches.
 */
import { createHmac } from 'crypto';
import type { SignSpec } from './descriptor.types';
import { signatureHeader, signChain, signingTime } from './sign';

const SIGN: SignSpec = {
  algo: 'hmac_sha256',
  secret: '${env:K}',
  fields: ['order_id', 'amount', 'user_data.user_phone', 'app_space_key'],
  separator: ':',
  missing: 'null',
  encoding: 'hex',
  header: 'hmac-signature',
  header_format: 't={{timestamp}},s={{signature}}',
  timestamp: 'unix_s',
  empty: 'as_is',
};
const noValue = () => {
  throw new Error('pas de champ { value }');
};

describe('signChain (X1)', () => {
  it('champs du corps rendu, nombres en texte, absent ou null = missing', () => {
    expect(signChain(SIGN, { order_id: 'o1', amount: '200', user_data: { user_phone: '2376' }, app_space_key: 'ask' }, noValue)).toBe('o1:200:2376:ask');
    expect(signChain(SIGN, { order_id: 'o1', amount: 200, user_data: { user_phone: null } }, noValue)).toBe('o1:200:null:null');
    expect(signChain(SIGN, undefined, noValue)).toBe('null:null:null:null');
  });

  it('empty : as_is signe "" ; missing signe la valeur de missing', () => {
    const body = { order_id: 'o1', amount: '200', user_data: { user_phone: '' }, app_space_key: 'k' };
    expect(signChain(SIGN, body, noValue)).toBe('o1:200::k');
    expect(signChain({ ...SIGN, empty: 'missing' }, body, noValue)).toBe('o1:200:null:k');
    expect(signChain({ ...SIGN, empty: undefined, separator: undefined, missing: undefined }, body, noValue)).toBe('o1:200::k');
  });

  it('{ value } rendu par l\'appelant avec son indice ; objet signe en JSON ; booleen en texte', () => {
    const s: SignSpec = { ...SIGN, fields: ['o', { value: '${secret:x}' }, 'b'] };
    const seen: number[] = [];
    expect(signChain(s, { o: { a: 1 }, b: true }, (t, i) => (seen.push(i), `V(${t})`))).toBe('{"a":1}:V(${secret:x}):true');
    expect(seen).toEqual([1]);
  });
});

describe('signatureHeader (X1)', () => {
  it('HMAC hex dans le format t=...,s=... ; horodatage non signe', () => {
    const [h, v] = signatureHeader(SIGN, 'o1:200:2376:ask', 'cle', 1_700_000_000_123);
    expect(h).toBe('hmac-signature');
    expect(v).toBe(`t=1700000000,s=${createHmac('sha256', 'cle').update('o1:200:2376:ask').digest('hex')}`);
  });

  it('sha512, base64, format et horodatage par defaut, iso et ms', () => {
    const s: SignSpec = { algo: 'hmac_sha512', secret: 'x', fields: ['a'], header: 'X-Sig', encoding: 'base64' };
    expect(signatureHeader(s, 'c', 'k', 0)).toEqual(['x-sig', createHmac('sha512', 'k').update('c').digest('base64')]);
    expect(signatureHeader({ ...s, encoding: undefined, algo: 'hmac_sha256' }, 'c', 'k', 0)[1]).toBe(createHmac('sha256', 'k').update('c').digest('hex'));
    expect(signingTime('unix_ms', 1234)).toBe('1234');
    expect(signingTime('iso', 0)).toBe('1970-01-01T00:00:00.000Z');
    expect(signingTime(undefined, 1999)).toBe('1');
  });
});
