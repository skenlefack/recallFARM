/**
 * EF-VAC-06 / T-35 / GOV-06 : certificat signe, verification publique, PDF serveur.
 * Aucune base : la signature (KeysService reel, cle jetable), la validite (packs) et le rendu PDF sont testes avec des doublures.
 * pdfkit ecrit le texte en hexadecimal (`[<526563> 50 ...] TJ`) : `pdfText` le decode, et un test POSITIF prouve que
 * l'extraction trouve du texte connu, sinon un `not.toContain` ne prouverait rien (revue B2).
 */
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import QRCode from 'qrcode';

process.env.KEYS_DIR = mkdtempSync(join(tmpdir(), 'rf-cert-keys-'));
/* eslint-disable @typescript-eslint/no-var-requires */
const { reloadConfig } = require('../config');
/* eslint-enable @typescript-eslint/no-var-requires */
import { AppError } from '../common/errors';
import { b64url, KeysService } from '../common/keys.service';
import { certificateLines, certificateValidUntil, maskChip, maskNameWords, ownerInitials } from './certificate-lines';
import { CertificatesService, CertPayload, renderPdf } from './certificates.service';

const CHIP = '120093000418271';
const MASK_CASES: Array<[string, string, string]> = [
  ['Ǹkoa vaccine', 'Nkoa Awa', 'Ǹ. vaccine'],
  ['Łukasz Dr', 'lukasz', 'Ł. Dr'],
  ['Émilie', 'emilie Tchinda', 'É.'],
  ['ÉMILIE', 'Emilie', 'É.'],
  ['Dr Ba', 'Awa Nkoa', 'Dr Ba'],
  ['Straße', 'Strasse', 'S.'],
];
const OWNER = 'Awa Nkoa Mballa';
const PHONE = '+237690000001';

/** Texte d'un PDF non compresse : tableaux TJ en hexadecimal -> chaine latin1 (WinAnsi). */
function pdfText(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  const out: string[] = [];
  for (const tj of raw.matchAll(/\[([^\]]*)\]\s*TJ/g)) {
    out.push([...tj[1].matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => Buffer.from(h[1], 'hex').toString('latin1')).join(''));
  }
  return out.join('\n');
}

const payload = (over: Partial<CertPayload> = {}): CertPayload => ({
  v: 1,
  id: '55555555-5555-4555-8555-555555555555',
  animal_name: 'Rex',
  species: 'chien',
  disease: 'rage',
  disease_label: 'Rage',
  event_date: '2026-10-25',
  valid_until: '2999-10-25',
  iss: 'recallfarm',
  ...over,
});

describe('pdfText (utilitaire de test)', () => {
  it('trouve un texte connu dans un PDF non compresse (sinon les not.toContain ne prouvent rien)', async () => {
    const png = await QRCode.toBuffer('x', { margin: 1, width: 60 });
    const text = pdfText(await renderPdf({ product: 'Rabisin', product_batch_no: 'L42', performed_by: 'Dr Ba' }, payload(), png, false));
    expect(text).toContain('Certificat de vaccination');
    expect(text).toContain('Rabisin · L42');
    expect(text).toContain('Dr Ba');
  });
});

describe('maskChip / ownerInitials', () => {
  it('masks the chip and keeps initials only', () => {
    expect(maskChip(CHIP)).toBe('120 ••• ••• 271');
    expect(maskChip('12345')).toBe('12345');
    expect(maskChip(null)).toBeNull();
    expect(ownerInitials(OWNER)).toBe('A. N. M.');
    expect(ownerInitials('  émilie ')).toBe('É.');
    expect(ownerInitials(null)).toBe('');
  });
});

describe('certificateLines', () => {
  const base = { animal_name: 'Rex', species: 'chien', disease_label: 'Rage', event_date: '2026-10-25', valid_until: '2027-10-25' };
  it('B1 : masked chip, owner initials, never the full chip or full name', () => {
    const lines = certificateLines({ ...base, chip_number: CHIP, owner_full_name: OWNER, product: 'Rabisin', product_batch_no: 'L42', performed_by: 'Dr Ba' });
    expect(lines).toContainEqual(['Puce', '120 ••• ••• 271']);
    expect(lines).toContainEqual(['Propriétaire', 'A. N. M.']);
    expect(JSON.stringify(lines)).not.toContain(CHIP);
    expect(JSON.stringify(lines)).not.toContain('Nkoa');
  });
  it('m2 : a performed_by that carries the owner full name is reduced to initials', () => {
    const lines = certificateLines({ ...base, owner_full_name: OWNER, performed_by: 'Awa Nkoa Mballa (moi-même)' });
    expect(lines).toContainEqual(['Réalisé par', 'A. N. M. (moi-même)']);
    expect(certificateLines({ ...base, performed_by: 'Dr Ba', owner_full_name: OWNER })).toContainEqual(['Réalisé par', 'Dr Ba']);
  });
  it('m-B : performed_by is masked word by word (whole words of 3+ letters, accents ignored)', () => {
    expect(maskNameWords('Awa Nkoa', 'Awa Nkoa Mballa')).toBe('A. N.');
    expect(maskNameWords('Mme Nkoa', 'Awa Nkoa Mballa')).toBe('Mme N.');
    expect(maskNameWords('Dr Ba', 'Awa Nkoa Mballa')).toBe('Dr Ba');
    expect(maskNameWords('Dr Ba', 'Ba')).toBe('Dr Ba'); // 2-letter names are never matched
    expect(maskNameWords('Émilie vaccine', 'emilie Tchinda')).toBe('É. vaccine');
    expect(maskNameWords('Nkoaa', 'Nkoa')).toBe('Nkoaa'); // whole words only
    expect(maskNameWords(null, 'Awa')).toBe('');
    // Cases SHARED with apps/mobile/test/features/certificate_cache_test.dart (same table on both sides, n-2).
    for (const [text, name, expected] of MASK_CASES) expect(maskNameWords(text, name)).toBe(expected);
    expect(maskNameWords('Awa', null)).toBe('Awa');
    expect(certificateLines({ ...base, owner_full_name: OWNER, performed_by: 'Mme Nkoa' })).toContainEqual(['Réalisé par', 'Mme N.']);
  });
  it('no chip, no owner, no validity, expired mention', () => {
    const lines = certificateLines({ ...base, valid_until: null });
    expect(lines.map((l) => l[0])).not.toContain('Puce');
    expect(lines.map((l) => l[0])).not.toContain('Propriétaire');
    expect(lines).toContainEqual(['Valide jusqu’au', '—']);
    expect(lines).toContainEqual(['Produit / lot', '—']);
    expect(certificateLines({ ...base, expired: true })).toContainEqual(['Valide jusqu’au', '2027-10-25 (expiré)']);
  });
});

describe('certificateValidUntil (M2 : packs, jamais 365 en dur)', () => {
  const ev = { disease: 'rage', event_date: '2026-10-25', next_due: '2027-01-01' };
  const rule = { species: 'chien', validity_rule: { disease: 'rage', default_every_days: 1095 } };
  const proto = (disease: string, every_days: number) => ({ species: 'chien', recurring: { disease, every_days } });

  it('uses validity_rule.default_every_days (1095, not 365)', () => {
    expect(certificateValidUntil(ev, rule, [])).toBe('2029-10-24');
  });
  it('the FIRST matching protocol wins over the rule default (twin of entityValidity), not the last', () => {
    expect(certificateValidUntil(ev, rule, [proto('rage', 730), proto('rage', 180)])).toBe('2028-10-24');
  });
  it('without a rule for this disease: first recurring protocol, else next_due, else null', () => {
    expect(certificateValidUntil({ ...ev, disease: 'newcastle' }, rule, [proto('rage', 730), proto('newcastle', 90), proto('newcastle', 30)])).toBe('2027-01-23');
    expect(certificateValidUntil({ ...ev, disease: 'newcastle' }, rule, [proto('newcastle', 0)])).toBe('2027-01-01');
    expect(certificateValidUntil(ev, null, [])).toBe('2027-01-01');
    expect(certificateValidUntil({ ...ev, next_due: null }, null, [])).toBeNull();
    expect(certificateValidUntil({ disease: null, event_date: '2026-10-25' }, rule, [proto('rage', 10)])).toBeNull();
  });
});

describe('CertificatesService', () => {
  let keys: KeysService;
  let svc: CertificatesService;
  const farm = { id: 'f1', country: 'CM', owner_id: 'u1', name: 'Ferme Nkoa' };
  const event = { id: '55555555-5555-4555-8555-555555555555', farm_id: 'f1', subject_type: 'dog', subject_id: 'd1', disease: 'rage', event_date: '2026-10-25', next_due: null, product: 'Rabisin', product_batch_no: 'L42', performed_by: 'Dr Ba' };

  const build = (over: { rule?: unknown; protocols?: unknown[]; event?: Record<string, unknown>; subjectSpecies?: string } = {}) => {
    const ds = {
      getRepository: (e: { name: string }) => ({
        findOne: async () => (e.name === 'User' ? { id: 'u1', phone: PHONE, full_name: OWNER } : { ...event, ...(over.event ?? {}) }),
      }),
    };
    const access = { farm: async () => farm };
    const entitlements = { forFarm: async () => ({}), assertFeature: async () => undefined };
    const subjects = { load: async () => ({ type: 'dog', label: 'Rex', species: over.subjectSpecies ?? 'chien', production_type: null, entity: { chip_number: CHIP } }) };
    const params = {
      resolveFarm: async () => ({}),
      entityOf: async () => ({ species: 'chien', validity_rule: 'rule' in over ? over.rule : { disease: 'rage', default_every_days: 1095 } }),
      protocols: () => over.protocols ?? [],
      label: () => 'Rage',
    };
    return new CertificatesService(ds as never, access as never, subjects as never, params as never, keys, entitlements as never);
  };

  beforeAll(() => {
    reloadConfig();
    keys = new KeysService();
    svc = build();
  });

  const decode = (qr: string): Record<string, unknown> => JSON.parse(Buffer.from(qr.split('.')[0], 'base64url').toString('utf8'));

  it('B1 : the signed payload (readable base64url inside verify_url) carries neither chip nor owner data', async () => {
    const j = await svc.json({} as never, event.id);
    const body = decode(j.qr_payload);
    expect(Object.keys(body).sort()).toEqual(['animal_name', 'disease', 'disease_label', 'event_date', 'id', 'iss', 'species', 'v', 'valid_until']);
    expect(Buffer.from(j.qr_payload.split('.')[0], 'base64url').toString('utf8')).not.toContain(CHIP);
    expect(j.valid_until).toBe('2029-10-24'); // 1095 days of the pack rule, not 365
    expect(j.verify_url).toContain(encodeURIComponent(j.qr_payload));
  });

  it('M2 : a pack protocol replaces the default; null when nothing says how long', async () => {
    const j = await build({ protocols: [{ species: 'chien', recurring: { disease: 'rage', every_days: 730 } }] }).json({} as never, event.id);
    expect(j.valid_until).toBe('2028-10-24');
    const none = build({ rule: undefined, event: { disease: 'x' } });
    expect((await none.json({} as never, event.id)).valid_until).toBeNull();
    expect(svc.verify(svc.sign(payload({ valid_until: null })))).toMatchObject({ valid: true, valid_until: null, expired: null });
  });

  it('n-1 : the entity validity_rule applies to a subject of the SAME species only', async () => {
    const same = await build({ subjectSpecies: 'chien' }).json({} as never, event.id);
    expect(same.valid_until).toBe('2029-10-24'); // rule 1095 days
    const other = await build({ subjectSpecies: 'volaille' }).json({} as never, event.id);
    expect(other.valid_until).toBeNull(); // another species: no rule, no protocol, no next_due
    const withNext = await build({ subjectSpecies: 'volaille', event: { next_due: '2027-02-01' } }).json({} as never, event.id);
    expect(withNext.valid_until).toBe('2027-02-01');
  });

  it('B1/B2 : the server PDF prints the masked chip and initials, never the full chip, full name, phone or farm name', async () => {
    const text = pdfText(await svc.pdf({} as never, event.id, false));
    expect(text).toContain('Certificat de vaccination');
    expect(text).toContain('120 \x95\x95\x95 \x95\x95\x95 271');
    expect(text).toContain('A. N. M.');
    for (const leak of [CHIP, 'Nkoa', 'Mballa', PHONE, '690000001', 'Ferme']) expect(text).not.toContain(leak);
  });

  it('T-35: verify exposes only animal, disease and dates (no phone, no owner, no chip)', () => {
    const v = svc.verify(svc.sign(payload()));
    expect(v).toEqual({ valid: true, animal_name: 'Rex', species: 'chien', disease: 'Rage', disease_code: 'rage', event_date: '2026-10-25', valid_until: '2999-10-25', expired: false });
    expect(JSON.stringify(v)).not.toMatch(/phone|owner|proprietaire|chip|120093000418271|\+237/i);
  });

  it('an OLD signed QR that still carries a chip_number keeps verifying and never returns it', () => {
    const v = svc.verify(svc.sign({ ...payload(), chip_number: CHIP } as unknown as CertPayload));
    expect(v).toMatchObject({ valid: true, animal_name: 'Rex' });
    expect(JSON.stringify(v)).not.toContain(CHIP);
  });

  it('flags an expired certificate and falls back to the disease code without a label', () => {
    expect(svc.verify(svc.sign(payload({ valid_until: '2000-01-01', disease_label: '' })))).toMatchObject({ valid: true, expired: true, disease: 'rage' });
  });

  it('rejects a tampered payload, a foreign signature and unreadable content', () => {
    const [body, sig] = svc.sign(payload()).split('.');
    const forged = b64url(JSON.stringify(payload({ valid_until: '2999-12-31' })));
    expect(svc.verify(`${forged}.${sig}`)).toMatchObject({ valid: false, reason: 'signature_invalide', animal_name: null });
    expect(svc.verify(`${body}.${sig.replace(/^./, (c) => (c === 'A' ? 'B' : 'A'))}`)).toMatchObject({ valid: false, reason: 'signature_invalide' });
    const junk = b64url('not json');
    expect(svc.verify(`${junk}.${keys.sign(junk)}`)).toMatchObject({ valid: false, reason: 'contenu_illisible' });
  });

  it('validates the format with a 422 VALIDATION_ERROR', () => {
    for (const bad of ['', 'abc', 'a.b.c', 'a b.c', 'a.b!', undefined as never]) {
      let caught: unknown;
      try {
        svc.verify(bad);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(AppError);
      expect((caught as AppError).getStatus()).toBe(422);
      expect((caught as AppError).getResponse()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
    }
  });
});
