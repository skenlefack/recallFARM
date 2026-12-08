/**
 * ADR-020 P (D-13) : politique des mots de passe. Rejoue les cas de l'oracle de l'architecte
 * (tests/contract/auth-mot-de-passe/politique-hachage.contract.test.mjs) contre le vrai code, et prouve que la liste embarquee est
 * EXACTEMENT celle du contrat (docs/contracts/mots-de-passe-courants.json).
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { AppError } from '../common/errors';
import { COMMON_PASSWORDS, COMMON_PASSWORDS_VERSION } from './common-passwords';
import { assertPasswordPolicy, passwordRefusal, PASSWORD_REFUSAL_MESSAGES } from './password-policy';

const CONTRACT = resolve(__dirname, '../../../../docs/contracts');
const list = JSON.parse(readFileSync(resolve(CONTRACT, 'mots-de-passe-courants.json'), 'utf8')) as { version: string; entries: string[] };
const fragment = JSON.parse(readFileSync(resolve(CONTRACT, 'auth-mot-de-passe.openapi.json'), 'utf8')) as { 'x-password-policy': Record<string, unknown> };

describe('liste des mots de passe courants (copie du contrat)', () => {
  it('EF-AUT-01 : meme version, memes entrees, meme ordre que docs/contracts/mots-de-passe-courants.json', () => {
    expect(COMMON_PASSWORDS_VERSION).toBe(list.version);
    expect([...COMMON_PASSWORDS]).toEqual(list.entries);
    expect(COMMON_PASSWORDS.length).toBeGreaterThanOrEqual(100);
  });

  it('couvre les suites, les claviers AZERTY et QWERTY, le francais courant et le nom du produit', () => {
    for (const e of ['12345678', 'azerty123', 'azertyuiop', 'qwerty123', 'password', 'motdepasse', 'bienvenue', 'recallfarm']) expect(COMMON_PASSWORDS).toContain(e);
  });
});

describe('politique (oracle du contrat)', () => {
  it('les bornes du code sont celles du contrat x-password-policy', () => {
    const policy = fragment['x-password-policy'];
    expect(policy).toMatchObject({ min_length: 8, max_length: 128, max_bytes: 512, normalisation: 'NFKC', composition_rules: false, expiry: false, truncation: false });
  });

  it('longueur : 8 a 128 points de code apres NFKC, 512 octets au plus', () => {
    expect(passwordRefusal('court')).toBe('too_short');
    expect(passwordRefusal('1234567')).toBe('too_short');
    expect(passwordRefusal('p'.repeat(129))).toBe('too_long');
    expect(passwordRefusal('é'.repeat(128))).toBeNull(); // 256 octets
    expect(passwordRefusal('😀'.repeat(128))).toBeNull(); // 128 points de code, 512 octets : la limite exacte
    expect(passwordRefusal('😀'.repeat(128) + 'a')).toBe('too_long');
    expect(passwordRefusal('㏂'.repeat(32))).toBeNull(); // NFKC developpe ce caractere en 4 points de code (a.m.) : 128, la limite exacte
    expect(passwordRefusal('㏂'.repeat(33))).toBe('too_long'); // 132 apres NFKC, alors que 33 avant
  });

  it('liste : comparaison en minuscules apres NFKC', () => {
    expect(passwordRefusal('Azerty123')).toBe('too_common');
    expect(passwordRefusal('ＡＺＥＲＴＹ１２３')).toBe('too_common');
    expect(passwordRefusal('azerty-12345')).toBeNull();
  });

  it('identifiants : numero avec ou sans +, adresse, partie locale de 4 caracteres ou plus', () => {
    expect(passwordRefusal('+237690000001', { phone: '+237690000001' })).toBe('contains_identifier');
    expect(passwordRefusal('237690000001', { phone: '+237690000001' })).toBe('contains_identifier');
    expect(passwordRefusal('Awa.Eleveuse@Example.org', { email: 'awa.eleveuse@example.org' })).toBe('contains_identifier');
    expect(passwordRefusal('Awa.Eleveuse', { email: 'awa.eleveuse@example.org' })).toBe('contains_identifier');
    expect(passwordRefusal('abcdefghij', { email: 'abc@example.org' })).toBeNull(); // partie locale trop courte : pas comparee
    expect(passwordRefusal('xylophone9', { email: 'xylophone9@example.org' })).toBe('contains_identifier');
    expect(passwordRefusal('  autre-chose  ', { phone: null, email: null })).toBeNull();
  });

  it('aucune regle de composition, rien n est nettoye', () => {
    expect(passwordRefusal('cheval bleu du nord')).toBeNull();
    expect(passwordRefusal('aaaabbbb9')).toBeNull();
    expect(passwordRefusal(' espace en bord ')).toBeNull();
  });

  it('assertPasswordPolicy : 422 VALIDATION_ERROR, fields.<champ>, details.rule et details.reason', () => {
    expect(() => assertPasswordPolicy('password', 'cheval bleu du nord')).not.toThrow();
    const cases: Array<[string, 'too_short' | 'too_long' | 'too_common' | 'contains_identifier']> = [
      ['abc', 'too_short'],
      ['x'.repeat(200), 'too_long'],
      ['motdepasse', 'too_common'],
      ['237690000001', 'contains_identifier'],
    ];
    for (const [pw, reason] of cases) {
      let caught: AppError | undefined;
      try {
        assertPasswordPolicy('new_password', pw, { phone: '+237690000001' });
      } catch (e) {
        caught = e as AppError;
      }
      expect(caught).toBeInstanceOf(AppError);
      expect(caught?.getStatus()).toBe(422);
      expect(caught?.getResponse()).toEqual({
        error: { code: 'VALIDATION_ERROR', message: PASSWORD_REFUSAL_MESSAGES[reason], fields: { new_password: PASSWORD_REFUSAL_MESSAGES[reason] }, details: { rule: 'AUTH-PASSWORD-POLICY', reason } },
      });
    }
  });
});
