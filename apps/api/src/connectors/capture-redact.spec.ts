/** I-08a (ADR-017 D2) : masquage des cles dans la capture des reponses reelles. Valeurs de test fictives. */
import { anonymiseAmounts, encodedForms, leaksSecret, maskOpaqueValues, redactor } from './capture-redact';

const KEY = 'Ab+c/Def=ghIJkl0123456789xyzZYX9';
const secrets = [
  { name: 'i_space_key', value: KEY },
  { name: 'vide', value: '' },
];

describe('capture-redact', () => {
  it('liste les formes encodees (URL, JSON, base64, hex), plus longues en premier', () => {
    const forms = encodedForms(KEY);
    expect(forms).toEqual(expect.arrayContaining([KEY, encodeURIComponent(KEY), Buffer.from(KEY).toString('base64'), Buffer.from(KEY).toString('hex')]));
    expect(forms[0].length).toBeGreaterThanOrEqual(forms[forms.length - 1].length);
  });

  it('masque la valeur telle quelle, encodee dans une URL, en majuscules, en base64 et en hex', () => {
    const r = redactor(secrets);
    const url = `https://api.example.test/trans/auth?i_space_key=${encodeURIComponent(KEY)}`;
    expect(r(url)).toBe('https://api.example.test/trans/auth?i_space_key=<i_space_key>');
    expect(r(`x ${KEY.toUpperCase()} y`)).toBe('x <i_space_key> y');
    expect(r(Buffer.from(KEY).toString('base64'))).toBe('<i_space_key>');
    expect(r(Buffer.from(KEY).toString('hex'))).toBe('<i_space_key>');
    expect(r(new URLSearchParams({ i_space_key: KEY }).toString())).toBe('i_space_key=<i_space_key>');
    expect(leaksSecret(r(url), secrets)).toBe(false);
  });

  it('detecte une fuite sous toutes ses formes, sans casse', () => {
    expect(leaksSecret(`a=${encodeURIComponent(KEY).toLowerCase()}`, secrets)).toBe(true);
    expect(leaksSecret('rien', secrets)).toBe(false);
  });

  it('remplace les montants du solde par une valeur fictive et anonymise les textes libres', () => {
    const body = {
      status: 'GET_SUCCESS',
      data: { totalBalance: 15350, balancePerApps: [{ appName: 'Ma vraie appli', country: 'CM', amount: '1200.50', method: 'MTN_MOMO', active: true, extra: null }] },
    };
    expect(anonymiseAmounts(body)).toEqual({
      status: 'GET_SUCCESS',
      data: { totalBalance: 4200, balancePerApps: [{ appName: '<anonymise>', country: 'CM', amount: '4200', method: 'MTN_MOMO', active: true, extra: null }] },
    });
  });

  it('masque les jetons opaques des valeurs, garde les cles, les codes et nos identifiants', () => {
    const doc = { transactionIdentifier: 'Zq81kLmN0pQr', ours: 'rfcapture0123456789', status: 'REQUEST_OK', message: 'Unauthorized', list: ['abcdefghijkl1'], n: 3 };
    expect(maskOpaqueValues(doc, ['rfcapture0123456789'])).toEqual({
      transactionIdentifier: '<jeton:12>',
      ours: 'rfcapture0123456789',
      status: 'REQUEST_OK',
      // Un mot ordinaire de 12 lettres n'est pas un jeton : le message d'erreur reste lisible.
      message: 'Unauthorized',
      list: ['<jeton:13>'],
      n: 3,
    });
  });
});
