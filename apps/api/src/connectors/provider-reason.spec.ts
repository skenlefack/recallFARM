/**
 * Reason of a refused send read in the provider answer (paths declared by the connector, never a provider name in
 * code): short, one line, without the secrets of the connector, the recipient number nor the message text.
 */
import { providerCode, providerReason, REASON_MAX } from './provider-reason';

const BODY = {
  status: 'FAILED',
  results: [{ status: 'REJECTED', errorMessage: 'Sender ID not authorized' }],
  errorMessage: 'Top level',
  message: 'Generic',
  error: { code: 'bad code; <x>', details: { nested: true } },
};

describe('providerCode: first declared path holding a short identifier', () => {
  it('reads one path or a list, in order, skipping missing values and free text', () => {
    expect(providerCode(BODY, 'status')).toBe('FAILED');
    expect(providerCode(BODY, ['error.code', 'results.0.status', 'status'])).toBe('REJECTED');
    expect(providerCode(BODY, ['nothing', 'status'])).toBe('FAILED');
    expect(providerCode({ code: 4012 }, 'code')).toBe('4012');
    expect(providerCode({ code: 'A'.repeat(65) }, 'code')).toBeUndefined();
    expect(providerCode({ code: { x: 1 } }, 'code')).toBeUndefined();
    expect(providerCode(BODY, undefined)).toBeUndefined();
    expect(providerCode('not json', ['status'])).toBeUndefined();
  });
});

describe('providerReason: short and safe reason', () => {
  const ctx = { text: 'Vaccin du lot B2 demain', secrets: [{ name: 'secret', value: 'cle-tres-secrete-1234' }] };

  it('takes the first non-empty text value of the declared paths', () => {
    expect(providerReason(BODY, ['results.0.errorMessage', 'errorMessage', 'message'], ctx)).toBe('Sender ID not authorized');
    expect(providerReason({ results: [{ errorMessage: null }], errorMessage: '  ', message: 'Invalid request' }, ['results.0.errorMessage', 'errorMessage', 'message'], ctx)).toBe(
      'Invalid request',
    );
  });

  it('ignores objects, numbers, booleans and absent paths; nothing declared gives nothing', () => {
    expect(providerReason(BODY, ['error.details'], ctx)).toBeUndefined();
    expect(providerReason({ m: 12, b: true }, ['m', 'b'], ctx)).toBeUndefined();
    expect(providerReason(BODY, undefined, ctx)).toBeUndefined();
    expect(providerReason(BODY, [], ctx)).toBeUndefined();
    expect(providerReason(null, ['message'], ctx)).toBeUndefined();
  });

  it('masks the recipient number in every common writing, and any long run of digits', () => {
    for (const written of ['+237690000001', '237690000001', '690000001', '+237 6 90 00 00 01', '00237-690-000-001']) {
      const r = providerReason({ m: `Invalid number ${written} refused` }, ['m'], ctx) as string;
      expect(r).toBe('Invalid number <numero> refused');
      expect(r).not.toMatch(/\d{6}/);
    }
    expect(providerReason({ m: 'Error 42 at step 7' }, ['m'], ctx)).toBe('Error 42 at step 7');
  });

  it('masks the message text and the connector secrets, whatever their case or encoding', () => {
    expect(providerReason({ m: 'Rejected: vaccin du lot b2 demain (spam)' }, ['m'], ctx)).toBe('Rejected: <texte> (spam)');
    expect(providerReason({ m: 'bad key CLE-TRES-SECRETE-1234' }, ['m'], ctx)).toBe('bad key <secret>');
    expect(providerReason({ m: `bad key ${encodeURIComponent('cle-tres-secrete-1234')}` }, ['m'], ctx)).toBe('bad key <secret>');
    // A short text is not masked (it would erase ordinary words of the reason).
    expect(providerReason({ m: 'ok is not allowed' }, ['m'], { ...ctx, text: 'ok' })).toBe('ok is not allowed');
  });

  it('masks e-mail addresses (with or without a dot in the domain), keeping only first letters and the last label', () => {
    expect(providerReason({ m: 'Found inactive addresses: serge.k@mail.exemple.cm, a@b.org.' }, ['m'], ctx)).toBe('Found inactive addresses: s***@m***.cm, a***@b***.org.');
    expect(providerReason({ m: "Invalid 'To' address: 'eleveur@exemple'." }, ['m'], ctx)).toBe("Invalid 'To' address: 'e***@e***'.");
  });

  it('keeps one line without control characters, at most REASON_MAX characters', () => {
    expect(providerReason({ m: 'line one\r\nline\ttwo\u0000\u001b[31m' }, ['m'], ctx)).toBe('line one line two [31m');
    const long = providerReason({ m: 'é'.repeat(500) }, ['m'], ctx) as string;
    expect(REASON_MAX).toBe(200);
    expect([...long]).toHaveLength(200);
    expect(long.endsWith('…')).toBe(true);
    expect(providerReason({ m: 'x'.repeat(200) }, ['m'], ctx)).toBe('x'.repeat(200));
  });

  it('masks a secret before truncating (no partial secret at the cut)', () => {
    const r = providerReason({ m: `${'a '.repeat(95)}cle-tres-secrete-1234` }, ['m'], ctx) as string;
    expect(r).not.toContain('cle-tres');
    expect(r.length).toBeLessThanOrEqual(200);
  });
});
