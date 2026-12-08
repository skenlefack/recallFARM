/**
 * SEC-01 (lot P1.4, ADR-018) : normalisations de securite de l'inscription. Voir docs/security/modele-menace-inscription-purge.md.
 * Un essai par numero ET par e-mail : l'empreinte doit etre la meme pour toutes les ecritures d'une meme boite (casse, +etiquette,
 * points gmail, pleine chasse, IDN) ; les cles de limitation par IP ne doivent jamais mettre tout IPv4 dans un seul seau.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  SIGNUP_LIMITS,
  ipRateKeys,
  normaliseEmail,
  phoneRangeKey,
  trialEmailKey,
  trialFingerprint,
} from './signup-identity';
import { isEmailAddress } from '../text';

describe('normaliseEmail (adresse gardee et index lower(email))', () => {
  it('retire les espaces et met en minuscules', () => {
    expect(normaliseEmail('  Awa.Ndiaye@Gmail.COM ')).toBe('awa.ndiaye@gmail.com');
  });
  // Revue SEC-01 M2 : meme regle ASCII que users.email (common/text.ts isEmailAddress). Avant, normaliseEmail gardait
  // une adresse accentuee (« elise » avec e accent aigu), que parseIdentifier, le profil et l'envoi refusent ensuite.
  // Refus voulu, pas un affaiblissement.
  it.each([
    ['\u00e9lise@exemple.cm', 'partie locale non ASCII, e accent aigu compose'],
    ['e\u0301lise@exemple.cm', 'partie locale non ASCII, e accent aigu decompose (NFD)'],
    ['awa@ex\u00e4mple.cm', 'domaine IDN non converti'],
    ['\uff41\uff57\uff41@exemple.cm', 'pleine chasse'],
    ['\u212Aawa@exemple.cm', 'signe kelvin, qui devient « k » en minuscules : controle AVANT la mise en minuscules'],
    ['a..b@exemple.cm', 'partie vide entre deux points'],
    ['a@-exemple.cm', 'label commencant par un tiret'],
    ['a@exemple.c', 'domaine de premier niveau d une lettre'],
    [`${'a'.repeat(65)}@exemple.cm`, 'partie locale de plus de 64 caracteres'],
  ])('refuse %j (%s, regle isEmailAddress)', (raw) => {
    expect(normaliseEmail(raw)).toBeNull();
  });
  it('toute adresse acceptee passe isEmailAddress (users.email, parseIdentifier)', () => {
    for (const raw of ['  Awa.Ndiaye@Gmail.COM ', 'a.b+ferme@gmail.com', 'x_y%z-1@sous.domaine.cm']) {
      const s = normaliseEmail(raw);
      expect(s).not.toBeNull();
      expect(isEmailAddress(s)).toBe(true);
    }
  });
  it('garde la sous-adresse et les points (adresse reelle de la personne)', () => {
    expect(normaliseEmail('a.b+ferme@gmail.com')).toBe('a.b+ferme@gmail.com');
  });
  it.each([
    ['', 'vide'],
    ['sansarobase.cm', 'sans @'],
    ['a@b@c.cm', 'deux @'],
    ['@exemple.cm', 'partie locale vide'],
    ['a@', 'domaine vide'],
    ['a@localhost', 'domaine sans point'],
    ['a@exemple..cm', 'label vide'],
    ['a b@exemple.cm', 'espace interne'],
    ['a\u0000@exemple.cm', 'caractere de controle'],
    ['a\u007f@exemple.cm', 'DEL'],
    ['a\u0085@exemple.cm', 'controle C1'],
    ['"a"@exemple.cm', 'partie locale entre guillemets'],
    [`${'a'.repeat(250)}@x.cm`, 'plus de 254 caracteres'],
  ])('refuse %j (%s)', (raw) => {
    expect(normaliseEmail(raw)).toBeNull();
  });
  it('refuse une valeur qui n est pas une chaine', () => {
    expect(normaliseEmail(undefined as unknown as string)).toBeNull();
  });
});

describe('trialEmailKey (empreinte et compteurs : contournement de l essai unique)', () => {
  it.each([
    ['Awa@Exemple.cm', 'awa@exemple.cm'],
    ['awa+essai2@exemple.cm', 'awa@exemple.cm'],
    ['awa+a+b@exemple.cm', 'awa@exemple.cm'],
    ['a.w.a@gmail.com', 'awa@gmail.com'],
    ['A.W.A+x@GoogleMail.com', 'awa@gmail.com'],
    ['awa@gmail.com.', 'awa@gmail.com'],
    ['ａｗａ@exemple.cm', 'awa@exemple.cm'],
    ['awa@exämple.cm', 'awa@xn--exmple-cua.cm'],
    ['awa@EXÄMPLE.cm', 'awa@xn--exmple-cua.cm'],
  ])('%j -> %j', (raw, key) => {
    expect(trialEmailKey(raw)).toBe(key);
  });
  it('ne retire PAS les points hors gmail (outlook, yahoo : boites differentes)', () => {
    expect(trialEmailKey('a.wa@outlook.com')).toBe('a.wa@outlook.com');
    expect(trialEmailKey('a.wa@yahoo.fr')).not.toBe(trialEmailKey('awa@yahoo.fr'));
  });
  it.each([
    ['+essai@exemple.cm', 'partie locale vide apres +'],
    ['...@gmail.com', 'partie locale vide apres points gmail'],
    ['a@-invalide-.cm\u0000', 'controle'],
    ['a@xn--a.cm', 'domaine IDN invalide'],
    ['a@.', 'domaine vide apres point final'],
    ['a@b', 'domaine sans point'],
    ['pas une adresse', 'forme'],
    ['a@b@c.cm', 'deux @'],
    ['@exemple.cm', 'partie locale vide'],
    ['a@', 'domaine vide'],
    ['"a"@exemple.cm', 'guillemets'],
    ['a@exemple.cm', 'controle C1'],
    [`${'a'.repeat(250)}@x.cm`, 'plus de 254 caracteres'],
  ])('refuse %j (%s)', (raw) => {
    expect(trialEmailKey(raw)).toBeNull();
  });
  it('refuse une valeur qui n est pas une chaine', () => {
    expect(trialEmailKey(42 as unknown as string)).toBeNull();
  });
});

describe('phoneRangeKey (tranche de numeros : numero E.164 sans ses 3 derniers chiffres)', () => {
  it('retire les 3 derniers chiffres', () => {
    expect(phoneRangeKey('+237690123456')).toBe('+237690123');
    expect(phoneRangeKey('+237690123999')).toBe(phoneRangeKey('+237690123000'));
  });
  it.each(['237690123456', '+0237690123', '+2376', '+237 690 123 456', '', '+1234567890123456'])('refuse %j (pas E.164)', (raw) => {
    expect(phoneRangeKey(raw)).toBeNull();
  });
  it('refuse une valeur qui n est pas une chaine', () => {
    expect(phoneRangeKey(null as unknown as string)).toBeNull();
  });
});

describe('ipRateKeys (cles par adresse et par prefixe)', () => {
  it('IPv4 : adresse et /24', () => {
    expect(ipRateKeys('41.202.219.77')).toEqual({ family: 4, address: '41.202.219.77', prefix: '41.202.219.0/24' });
  });
  it('IPv4 mappee en IPv6 (Express) : traitee comme IPv4, jamais un seul seau ::/64 pour tout IPv4', () => {
    expect(ipRateKeys('::ffff:41.202.219.77')).toEqual({ family: 4, address: '41.202.219.77', prefix: '41.202.219.0/24' });
    expect(ipRateKeys('::FFFF:29ca:db4d')).toEqual({ family: 4, address: '41.202.219.77', prefix: '41.202.219.0/24' });
    expect(ipRateKeys('::ffff:41.202.219.77')!.prefix).not.toBe(ipRateKeys('::ffff:102.244.1.1')!.prefix);
  });
  it('NAT64 (64:ff9b::/96) : IPv4 embarquee', () => {
    expect(ipRateKeys('64:ff9b::29ca:db4d')).toEqual({ family: 4, address: '41.202.219.77', prefix: '41.202.219.0/24' });
  });
  it('IPv6 : le /64 est l adresse (un appareil), le /48 est le prefixe', () => {
    expect(ipRateKeys('2c0f:f8f0:1234:5678:aaaa:bbbb:cccc:dddd')).toEqual({ family: 6, address: '2c0f:f8f0:1234:5678::/64', prefix: '2c0f:f8f0:1234::/48' });
    expect(ipRateKeys('2C0F:F8F0:1234:5678::1')!.address).toBe(ipRateKeys('2c0f:f8f0:1234:5678:ffff::9')!.address);
    expect(ipRateKeys('2c0f:f8f0::1')).toEqual({ family: 6, address: '2c0f:f8f0:0:0::/64', prefix: '2c0f:f8f0:0::/48' });
    expect(ipRateKeys('2c0f:f8f0::')).toEqual({ family: 6, address: '2c0f:f8f0:0:0::/64', prefix: '2c0f:f8f0:0::/48' });
    expect(ipRateKeys('::1')).toEqual({ family: 6, address: '0:0:0:0::/64', prefix: '0:0:0::/48' });
    expect(ipRateKeys('fe80::1%eth0')).toEqual({ family: 6, address: 'fe80:0:0:0::/64', prefix: 'fe80:0:0::/48' });
    expect(ipRateKeys('2c0f:f8f0:1:2:3:4:1.2.3.4')).toEqual({ family: 6, address: '2c0f:f8f0:1:2::/64', prefix: '2c0f:f8f0:1::/48' });
  });
  it.each(['', 'localhost', '300.1.1.1', '1.2.3', '::ffff:zz', 'abc::def::1', '1.2.3.4%eth0'])('refuse %j', (raw) => {
    expect(ipRateKeys(raw)).toBeNull();
  });
  it('refuse une valeur qui n est pas une chaine', () => {
    expect(ipRateKeys(undefined as unknown as string)).toBeNull();
  });
});

describe('trialFingerprint (HMAC-SHA256 a poivre, separation des usages)', () => {
  const pepper = Buffer.alloc(32, 7);
  it('stable, hexadecimal, different selon le type et le poivre', () => {
    const a = trialFingerprint('phone', '+237690123456', pepper);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(trialFingerprint('phone', '+237690123456', pepper)).toBe(a);
    expect(trialFingerprint('email', '+237690123456', pepper)).not.toBe(a);
    expect(trialFingerprint('phone', '+237690123456', Buffer.alloc(32, 8))).not.toBe(a);
  });
  it('refuse un poivre de moins de 32 octets et une valeur vide', () => {
    expect(() => trialFingerprint('phone', '+237690123456', Buffer.alloc(31))).toThrow(/poivre/);
    expect(() => trialFingerprint('email', '', pepper)).toThrow(/vide/);
  });
  it('refuse un type inconnu', () => {
    expect(() => trialFingerprint('nom' as 'phone', 'x', pepper)).toThrow(/type/);
  });
});

describe('SIGNUP_LIMITS = tableau du modele de menaces (BE-01 et OPS-02 reprennent ces valeurs)', () => {
  const doc = readFileSync(join(__dirname, '../../../../../docs/security/modele-menace-inscription-purge.md'), 'utf8');
  const rows = new Map<string, { limit: number; windowS: number }>();
  for (const line of doc.split(/\r?\n/)) {
    const m = /^\| (SIG-L\d{2}) \| `([a-z0-9_]+)` \| (\d+) \| (\d+) \|/.exec(line);
    if (m) rows.set(m[2], { limit: Number(m[3]), windowS: Number(m[4]) });
  }
  it('chaque valeur du code est dans le tableau, a l identique', () => {
    expect(rows.size).toBeGreaterThan(0);
    expect(Object.fromEntries(rows)).toEqual(SIGNUP_LIMITS);
  });
  it('valeurs coherentes : duree de vie des codes = RG-AUT-01, 5 echecs par etape', () => {
    expect(SIGNUP_LIMITS.code_ttl).toEqual({ limit: 1, windowS: 600 });
    expect(SIGNUP_LIMITS.code_fails_per_step.limit).toBe(5);
    expect(SIGNUP_LIMITS.sms_daily_budget.limit).toBeGreaterThan(SIGNUP_LIMITS.sms_hourly_budget.limit);
  });
});
