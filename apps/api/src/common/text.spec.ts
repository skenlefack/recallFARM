import { CountryPhone, csvEscape, E164, isEmailAddress, maskEmail, normalisePhone, phoneFormatError, toCsv } from './text';

describe('csvEscape (exports CSV, injection de formules)', () => {
  it('neutralises cells a spreadsheet would run as formulas', () => {
    expect(csvEscape('=HYPERLINK("http://x","clic")')).toBe(`"'=HYPERLINK(""http://x"",""clic"")"`);
    expect(csvEscape('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvEscape('+cmd|calc')).toBe("'+cmd|calc");
    expect(csvEscape('-2+3+cmd')).toBe("'-2+3+cmd");
    expect(csvEscape('\tx')).toBe("'\tx");
  });

  it('keeps numbers, phones and ordinary text unchanged', () => {
    expect(csvEscape(-12.5)).toBe('-12.5');
    expect(csvEscape('-12.5')).toBe('-12.5');
    expect(csvEscape('+237690000001')).toBe('+237690000001');
    expect(csvEscape('+237 690 00 00 01')).toBe('+237 690 00 00 01');
    expect(csvEscape('Ferme Biyong')).toBe('Ferme Biyong');
    expect(csvEscape('a;b')).toBe('"a;b"');
    expect(csvEscape(null)).toBe('');
    expect(csvEscape({ a: 1 })).toBe('"{""a"":1}"');
  });

  it('toCsv writes one header line and one line per row', () => {
    expect(toCsv(['id', 'name'], [{ id: 1, name: '=1+1' }])).toBe("id,name\n1,'=1+1\n");
  });
});

describe('normalisePhone (indicatif tire du pack pays, jamais code en dur)', () => {
  // Normalisation cases are the shared vectors (packages/params/vectors/phone.json, params/phone.spec.ts).
  const cm: CountryPhone = { calling_code: '237', national_numbers: [{ prefixes: ['6'], length: 9 }] };

  it('returns the cleaned input unchanged when it is not a phone, for E164 to refuse', () => {
    expect(normalisePhone('6 90 00 00 01')).toBe('690000001');
    expect(normalisePhone('77.000-0001', cm)).toBe('770000001');
    expect(E164.test(normalisePhone('690000001'))).toBe(false);
    expect(normalisePhone('6 90 00 00 01', cm)).toBe('+237690000001');
  });

  it('gives a clear message, with the calling code when the country has one', () => {
    expect(phoneFormatError(cm)).toBe('format E.164 attendu (+237…) ou numéro national du pays');
    expect(phoneFormatError(null)).toBe('format E.164 attendu (+ indicatif du pays) : aucun format national connu pour ce pays');
    expect(phoneFormatError()).toBe('format E.164 attendu (+ indicatif du pays) : aucun format national connu pour ce pays');
  });
});

describe('maskEmail / isEmailAddress (codes de connexion par e-mail)', () => {
  it('masks an address: first letters and the last label only', () => {
    expect(maskEmail('serge@gmail.com')).toBe('s***@g***.com');
    expect(maskEmail('a.b@mail.exemple.cm')).toBe('a***@m***.cm');
    expect(maskEmail('x@localhost')).toBe('x***@l***');
    for (const bad of ['', '@', 'pas-une-adresse', '@domaine.cm', 'nom@']) expect(maskEmail(bad)).toBe('***');
  });

  it('accepts plain addresses only', () => {
    for (const ok of ['no-reply@recallfarm.com', 'Serge.K+rf@mail-exemple.cm', 'a@b.co']) expect(isEmailAddress(ok)).toBe(true);
    for (const bad of [
      undefined,
      42,
      '',
      'RecallFarm <no-reply@recallfarm.com>',
      'a b@c.cm',
      'a@b',
      'a..b@c.cm',
      '.a@c.cm',
      'a.@c.cm',
      'a@-c.cm',
      'a@c-.cm',
      'a@c..cm',
      'a@c.c',
      `${'a'.repeat(65)}@c.cm`,
      `a@${'b'.repeat(250)}.cm`,
      'a@b.cm\n',
    ])
      expect(isEmailAddress(bad)).toBe(false);
  });
});
