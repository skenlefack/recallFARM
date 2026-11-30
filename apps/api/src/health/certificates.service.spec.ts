/**
 * EF-VAC-06 / T-35 / GOV-06 : certificat signe, verification publique, PDF serveur.
 * Aucune base : la signature (KeysService reel, cle jetable) et le rendu PDF sont des fonctions pures.
 */
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import QRCode from 'qrcode';

process.env.KEYS_DIR = mkdtempSync(join(tmpdir(), 'rf-cert-keys-'));
/* eslint-disable @typescript-eslint/no-var-requires */
const { reloadConfig } = require('../config');
/* eslint-enable @typescript-eslint/no-var-requires */
import { b64url, KeysService } from '../common/keys.service';
import { CertificatesService, CertPayload, renderPdf } from './certificates.service';

const payload = (over: Partial<CertPayload> = {}): CertPayload => ({
  v: 1,
  id: '55555555-5555-4555-8555-555555555555',
  animal_name: 'Rex',
  species: 'chien',
  disease: 'rage',
  disease_label: 'Rage',
  event_date: '2026-10-25',
  valid_until: '2999-10-25',
  chip_number: '120093000418271',
  iss: 'recallfarm',
  ...over,
});

describe('CertificatesService (verify)', () => {
  let keys: KeysService;
  let svc: CertificatesService;
  beforeAll(() => {
    reloadConfig();
    keys = new KeysService();
    svc = new CertificatesService(undefined as never, undefined as never, undefined as never, undefined as never, keys, undefined as never);
  });

  it('T-35: a signed payload verifies and exposes only animal, disease and dates (no phone, no owner, no chip)', () => {
    const v = svc.verify(svc.sign(payload()));
    expect(v).toEqual({ valid: true, animal_name: 'Rex', species: 'chien', disease: 'Rage', disease_code: 'rage', event_date: '2026-10-25', valid_until: '2999-10-25', expired: false });
    const json = JSON.stringify(v);
    expect(json).not.toMatch(/phone|owner|proprietaire|120093000418271|\+237/i);
  });

  it('flags an expired certificate and falls back to the disease code without a label', () => {
    const v = svc.verify(svc.sign(payload({ valid_until: '2000-01-01', disease_label: '' })));
    expect(v).toMatchObject({ valid: true, expired: true, disease: 'rage' });
  });

  it('rejects a tampered payload, a foreign signature and unreadable content', () => {
    const [body, sig] = svc.sign(payload()).split('.');
    const forged = b64url(JSON.stringify(payload({ valid_until: '2999-12-31' })));
    expect(svc.verify(`${forged}.${sig}`)).toMatchObject({ valid: false, reason: 'signature_invalide', animal_name: null });
    expect(svc.verify(`${body}.${sig.replace(/^./, (c) => (c === 'A' ? 'B' : 'A'))}`)).toMatchObject({ valid: false, reason: 'signature_invalide' });
    const junk = b64url('not json');
    expect(svc.verify(`${junk}.${keys.sign(junk)}`)).toMatchObject({ valid: false, reason: 'contenu_illisible' });
  });

  it('validates the format (422)', () => {
    for (const bad of ['', 'abc', 'a.b.c', 'a b.c', 'a.b!']) expect(() => svc.verify(bad)).toThrow();
    expect(() => svc.verify(undefined as never)).toThrow();
  });
});

describe('renderPdf (server PDF)', () => {
  it('produces an A5 PDF with title metadata and a QR image, and no owner field', async () => {
    const png = await QRCode.toBuffer('https://example.test/verifier?payload=abc', { margin: 1, width: 120 });
    const full = await renderPdf({ product: 'Rabisin', product_batch_no: 'L42', performed_by: 'Dr Ba' }, payload(), png, false);
    const raw = full.toString('latin1');
    expect(raw.startsWith('%PDF-')).toBe(true);
    expect(raw).toContain('/MediaBox [0 0 419.53 595.28]');
    expect(raw).toContain('/Subtype /Image');
    expect(raw).not.toMatch(/Exploitation|phone|\+237/i);
    const bare = await renderPdf({ product: null, product_batch_no: null, performed_by: null }, payload({ chip_number: null }), png);
    expect(bare.length).toBeGreaterThan(1000);
  });
});
