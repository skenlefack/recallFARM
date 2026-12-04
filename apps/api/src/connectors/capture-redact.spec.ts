/** I-08a (ADR-017 D2) : masquage des cles dans la capture des reponses reelles. Valeurs de test fictives. */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import {
  anonymiseAmounts,
  buildFixtureIndex,
  encodedForms,
  envelopeDataKind,
  FixtureIndex,
  fixtureIndexEntry,
  leaksSecret,
  maskOpaqueValues,
  redactor,
} from './capture-redact';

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

describe('index des fixtures (revue I-06 mineur 7 : un seul format, celui du script)', () => {
  const dir = join(__dirname, '../../test/fixtures/nokash');
  const fixtures = readdirSync(dir)
    .filter((f) => /^\d{2}-[a-z0-9-]+\.json$/.test(f))
    .map((f) => ({ id: f.replace(/\.json$/, ''), fixture: JSON.parse(readFileSync(join(dir, f), 'utf8')) as unknown }));

  it("l'index committe est exactement celui que reconstruit le script depuis les fixtures", () => {
    const committed = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')) as FixtureIndex;
    expect(Object.keys(committed).sort()).toEqual(['calls_last_run', 'results', 'updated_at']);
    expect(committed.results).toEqual(buildFixtureIndex(fixtures, 0).results);
    expect(committed.results.map((r) => r.id)).toEqual(['01-options-payin', '02-options-payout', '03-statut-formulaire-inconnu', '04-statut-query-inconnu', '05-auth-solde', '06-solde']);
  });

  it('entrees de forme inattendue : null et genre de data, jamais d\'exception', () => {
    expect(fixtureIndexEntry('x', null)).toEqual({ id: 'x', captured_at: null, http_status: null, content_type: null, status: null, data: 'pas une enveloppe' });
    expect(envelopeDataKind({ data: [1] })).toBe('tableau');
    expect(envelopeDataKind({})).toBe('absent');
    expect(envelopeDataKind({ data: 3 })).toBe('number');
    const idx = buildFixtureIndex([{ id: 'b', fixture: {} }, { id: 'a', fixture: { response: { body: 'texte' } } }], 2, new Date('2026-12-04T00:00:00Z'));
    expect(idx).toEqual({ updated_at: '2026-12-04T00:00:00.000Z', calls_last_run: 2, results: [expect.objectContaining({ id: 'a', data: 'pas une enveloppe' }), expect.objectContaining({ id: 'b' })] });
  });
});

describe('revue I-06 mineur 8 : base64 sur les 3 alignements et double encodage', () => {
  it.each([0, 1, 2, 3, 4, 5])('secret encode en base64 au milieu d\'un document, decalage %i', (offset) => {
    const doc = Buffer.concat([Buffer.from('p'.repeat(offset)), Buffer.from(`{"k":"${KEY}","z":1}`)]);
    for (const enc of ['base64', 'base64url'] as const) {
      const text = doc.toString(enc);
      expect(leaksSecret(text, secrets)).toBe(true);
      expect(leaksSecret(redactor(secrets)(text), secrets)).toBe(false);
    }
  });
  it('double encodage URL', () => {
    const twice = encodeURIComponent(encodeURIComponent(KEY));
    expect(leaksSecret(`u=${twice}`, secrets)).toBe(true);
    expect(redactor(secrets)(`u=${twice}`)).toBe('u=<i_space_key>');
  });
});
