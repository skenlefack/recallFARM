import { csvEscape, toCsv } from './text';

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
