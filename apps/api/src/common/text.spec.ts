import { CountryPhone, csvEscape, E164, normalisePhone, phoneFormatError, toCsv } from './text';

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
  // A country phone block as read from a published country pack (params/phone.ts countryPhoneOf).
  const cm: CountryPhone = { calling_code: '237', national: /^6\d{8}$/ };
  const sn: CountryPhone = { calling_code: '221', national: /^7\d{8}$/ };

  it('keeps E.164 numbers and converts the 00 prefix, with or without a country', () => {
    expect(normalisePhone('+237 690 00 00 01')).toBe('+237690000001');
    expect(normalisePhone('00237690000001')).toBe('+237690000001');
    expect(normalisePhone('+221-77.000.00.01', cm)).toBe('+221770000001');
    expect(normalisePhone('00221770000001', cm)).toBe('+221770000001');
  });

  it('without a country (or a country pack without phone block) a national number is NOT completed', () => {
    expect(normalisePhone('690000001')).toBe('690000001');
    expect(normalisePhone('690000001', null)).toBe('690000001');
    expect(E164.test(normalisePhone('690000001'))).toBe(false);
  });

  it("completes a national number with the country's calling code when it matches the national pattern", () => {
    expect(normalisePhone('690000001', cm)).toBe('+237690000001');
    expect(normalisePhone('6 90 00 00 01', cm)).toBe('+237690000001');
    expect(normalisePhone('770000001', sn)).toBe('+221770000001');
  });

  it('leaves a national number of another shape untouched (refused by E.164 afterwards)', () => {
    expect(normalisePhone('770000001', cm)).toBe('770000001');
    expect(normalisePhone('6900000011', cm)).toBe('6900000011');
    expect(normalisePhone('69000000', cm)).toBe('69000000');
    expect(normalisePhone('', cm)).toBe('');
    expect(normalisePhone('6900a0001', cm)).toBe('6900a0001');
  });

  it('never runs the pack pattern on long input', () => {
    const greedy: CountryPhone = { calling_code: '1', national: /^\d+$/ };
    expect(normalisePhone('1'.repeat(40), greedy)).toBe('1'.repeat(40));
    expect(normalisePhone('2025550123', greedy)).toBe('+12025550123');
  });

  it('gives a clear message, with the calling code when the country has one', () => {
    expect(phoneFormatError(cm)).toBe('format E.164 attendu (+237…) ou numéro national du pays');
    expect(phoneFormatError(null)).toBe('format E.164 attendu (+ indicatif du pays) : aucun format national connu pour ce pays');
    expect(phoneFormatError()).toBe('format E.164 attendu (+ indicatif du pays) : aucun format national connu pour ce pays');
  });
});
