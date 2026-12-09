/**
 * Commande d'exploitation accounts:release-phone (BE-16, D-15 Q-SEC05-01, auth-mot-de-passe x-operations['accounts:release-phone']) :
 * essai a blanc par defaut, --operator et --ticket obligatoires avec --execute, compte du site a numero non prouve seulement, `libere:<id>`,
 * audit sans numero, e-mail apres le COMMIT. Client SQL simule ; la requete reelle est couverte par test/release-phone.e2e-spec.ts.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { AUTH_EMAILS } from './auth-emails';
import {
  describeReleasePhone,
  notifyPhoneReleased,
  parseReleasePhoneArgs,
  parseReleasePhoneInput,
  PHONE_RELEASED_EMAIL,
  releasePhone,
  ReleasePhoneError,
  TICKET,
  otpCounterKeys,
  OTP_PHONE_COUNTER_PREFIXES,
  resetOtpCounters,
} from './release-phone';
import { SqlClient } from './set-email';

interface Row {
  id: string;
  phone: string;
  email: string | null;
  locale: string;
  origin: string;
  phone_verified: boolean;
  email_verified: boolean;
  account_status: string;
  deleted: boolean;
  created_at: Date;
}

const CREATED = new Date('2026-12-01T08:00:00Z');
const SITE: Row = { id: 'a0000000-0000-4000-8000-000000000001', phone: '+237690000001', email: 'Tiers@Exemple.cm', locale: 'fr', origin: 'site', phone_verified: false, email_verified: true, account_status: 'actif', deleted: false, created_at: CREATED };
const SITE_EN: Row = { ...SITE, id: 'a0000000-0000-4000-8000-000000000005', phone: '+237690000005', locale: 'en' };
const SITE_NO_MAIL: Row = { ...SITE, id: 'a0000000-0000-4000-8000-000000000006', phone: '+237690000006', email: null, email_verified: false };
const SITE_UNPROVEN_MAIL: Row = { ...SITE, id: 'a0000000-0000-4000-8000-000000000008', phone: '+237690000008', email_verified: false };
const SITE_DELETED: Row = { ...SITE, id: 'a0000000-0000-4000-8000-000000000007', phone: '+237690000007', deleted: true };
const IMPORTED: Row = { ...SITE, id: 'b0000000-0000-4000-8000-000000000002', phone: '+237690000002', origin: 'hors_site', email: null, email_verified: false };
const SITE_PROVEN: Row = { ...SITE, id: 'c0000000-0000-4000-8000-000000000003', phone: '+237690000003', phone_verified: true };

function fakeDb(rows: Row[], opts: { codes?: number; failOn?: RegExp; failRollback?: boolean; lostRow?: boolean } = {}) {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const db: SqlClient = {
    query: async <R>(sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      const res = (r: unknown[], n = r.length) => ({ rows: r as R[], rowCount: n });
      if (opts.failOn?.test(sql)) throw new Error('boom');
      if (sql === 'ROLLBACK' && opts.failRollback) throw new Error('rollback boom');
      if (sql.startsWith('SELECT id, email, locale')) return res(rows.filter((r) => r.phone === params?.[0]));
      if (sql.startsWith('SELECT count(*)')) return res([{ n: opts.codes ?? 0 }]);
      if (sql.startsWith('UPDATE users')) return opts.lostRow ? res([]) : res([{ phone: `libere:${params?.[0]}` }]);
      if (sql.startsWith('DELETE FROM otp_codes')) return res([], opts.codes ?? 0);
      return res([]);
    },
  };
  return { db, calls, verbs: () => calls.map((c) => c.sql.trim().split(/\s/)[0]) };
}

const exec = { execute: true, operator: 'SK', ticket: 'SUP-2026-0042' };
const refusal = async (p: Promise<unknown>): Promise<ReleasePhoneError> => (await p.then(() => null, (e: ReleasePhoneError) => e)) as ReleasePhoneError;

describe('essai a blanc (par defaut)', () => {
  it('compte du site a numero non prouve : masques, origine, preuves, date de creation, codes ; rien ecrit, ROLLBACK, aucun e-mail', async () => {
    const { db, calls, verbs } = fakeDb([SITE], { codes: 2 });
    const r = await releasePhone(db, { phone: SITE.phone, execute: false });
    expect(r.notice).toBeNull();
    expect(r.skipped).toBeNull();
    expect(r.released_phone).toBeNull();
    expect(r.outcome).toEqual({
      status: 'dry_run',
      user_id: SITE.id,
      phone_masked: '+23769••••01',
      email_masked: 'T***@E***.cm',
      origin: 'site',
      phone_verified: false,
      email_verified: true,
      account_status: 'actif',
      deleted: false,
      created_at: CREATED,
      otp_codes: 2,
    });
    expect(verbs()).toEqual(['BEGIN', 'SELECT', 'SELECT', 'ROLLBACK']);
    expect(calls[1].sql).toMatch(/FOR UPDATE/);
    expect(calls[1].sql).not.toMatch(/deleted_at IS NULL/); // « actif ou supprime »
    const text = describeReleasePhone(r.outcome);
    expect(text).toMatch(/SIMULATION, rien ecrit/);
    expect(text).toContain(`libere:${SITE.id}`);
    expect(text).toMatch(/2 code\(s\)/);
    expect(text).toMatch(/--execute --operator <vous> --ticket <reference>/);
    expect(text).not.toContain(SITE.phone);
    expect(text).not.toContain('Tiers@Exemple.cm');
  });

  it('--operator et --ticket sans --execute : acceptes et ignores (essai a blanc)', async () => {
    const { db, verbs } = fakeDb([SITE]);
    const r = await releasePhone(db, { phone: SITE.phone, execute: false, operator: 'SK', ticket: 'T-1' });
    expect(r.outcome.status).toBe('dry_run');
    expect(verbs()).not.toContain('UPDATE');
  });

  it('compte supprime (en delai de retractation, pas encore anonymise) : libere aussi, signale', async () => {
    const { db } = fakeDb([SITE_DELETED]);
    const r = await releasePhone(db, { phone: SITE_DELETED.phone, execute: false });
    expect(r.outcome.deleted).toBe(true);
    expect(describeReleasePhone(r.outcome)).toMatch(/suppression demandee/);
  });

  it('sans adresse : masque nul, texte « sans adresse »', async () => {
    const { db } = fakeDb([SITE_NO_MAIL]);
    const r = await releasePhone(db, { phone: SITE_NO_MAIL.phone, execute: false });
    expect(r.outcome.email_masked).toBeNull();
    expect(describeReleasePhone(r.outcome)).toMatch(/sans adresse/);
  });
});

describe('refus nommant la raison, rien ecrit', () => {
  it.each([
    ['compte inconnu', [] as Row[], '+237690000009', 'no_account', /compte inconnu.*deja libere/],
    ['compte hors_site (importe, invite, par code)', [IMPORTED], IMPORTED.phone, 'hors_site', /hors_site/],
    ['compte du site a numero prouve', [SITE_PROVEN], SITE_PROVEN.phone, 'phone_proven', /numero prouve.*verification hors outil/],
  ])('%s', async (_label, rows, phone, code, msg) => {
    for (const execute of [false, true]) {
      const { db, calls } = fakeDb(rows);
      const e = await refusal(releasePhone(db, { phone, ...exec, execute }));
      expect(e).toBeInstanceOf(ReleasePhoneError);
      expect(e.code).toBe(code);
      expect(e.message).toMatch(msg);
      expect(e.message).toMatch(/rien ecrit/);
      expect(e.message).not.toContain(phone);
      expect(calls.some((c) => /^(INSERT|UPDATE|DELETE)/.test(c.sql.trim()))).toBe(false);
      expect(calls[calls.length - 1].sql).toBe('ROLLBACK');
    }
  });

  it('hors_site prime sur la preuve du numero (raison la plus forte nommee)', async () => {
    const { db } = fakeDb([{ ...IMPORTED, phone_verified: true }]);
    expect((await refusal(releasePhone(db, { phone: IMPORTED.phone, ...exec }))).code).toBe('hors_site');
  });
});

describe('--execute', () => {
  it('une transaction : FOR UPDATE, pseudonyme libere:<id> sous le predicat du compte du site, codes supprimes, audit SANS numero, COMMIT ; e-mail a envoyer apres', async () => {
    const { db, calls, verbs } = fakeDb([SITE], { codes: 3 });
    const r = await releasePhone(db, { phone: '+237 690 000 001', ...exec });
    expect(verbs()).toEqual(['BEGIN', 'SELECT', 'SELECT', 'UPDATE', 'DELETE', 'INSERT', 'COMMIT']);
    const upd = calls.find((c) => c.sql.startsWith('UPDATE users')) as { sql: string; params: unknown[] };
    expect(upd.sql).toMatch(/SET phone = 'libere:' \|\| id::text/);
    expect(upd.sql).toContain("(users.account_origin = 'site' AND users.phone_verified_at IS NULL)");
    expect(upd.params).toEqual([SITE.id, SITE.phone]);
    expect(calls.find((c) => c.sql.startsWith('DELETE FROM otp_codes'))?.params).toEqual([SITE.phone]);
    // Aucune session ni lien revoque.
    expect(calls.some((c) => /refresh_tokens|auth_link_tokens/.test(c.sql))).toBe(false);
    const audit = calls.find((c) => c.sql.startsWith('INSERT INTO audit_log')) as { sql: string; params: unknown[] };
    expect(audit.sql).toMatch(/'users', \$1, 'update', NULL, 'exploitation'/);
    expect(JSON.parse(audit.params[1] as string)).toEqual({ field: 'phone', action: 'phone_released', source: 'accounts:release-phone', operator: 'SK', ticket: 'SUP-2026-0042' });
    expect(JSON.stringify(audit.params)).not.toMatch(/690000001|69••••01/);
    expect(r.outcome).toMatchObject({ status: 'released', otp_codes: 3, released_as: `libere:${SITE.id}` });
    expect(r.notice).toEqual({ user_id: SITE.id, email: 'Tiers@Exemple.cm', lang: 'fr', ticket: 'SUP-2026-0042' });
    expect(r.skipped).toBeNull();
    expect(r.released_phone).toBe(SITE.phone);
    const text = describeReleasePhone(r.outcome, 'envoye');
    expect(text).toMatch(/numero LIBERE/);
    expect(text).toMatch(/sans le numero/);
    expect(text).not.toContain(SITE.phone);
  });

  it('compte en anglais : e-mail en anglais ; sans adresse : aucun e-mail', async () => {
    expect((await releasePhone(fakeDb([SITE_EN]).db, { phone: SITE_EN.phone, ...exec })).notice?.lang).toBe('en');
    const none = await releasePhone(fakeDb([SITE_NO_MAIL]).db, { phone: SITE_NO_MAIL.phone, ...exec });
    expect(none.outcome.status).toBe('released');
    expect(none.notice).toBeNull();
    expect(none.skipped).toBe('sans_adresse');
    expect(none.released_phone).toBe(SITE_NO_MAIL.phone);
    expect(describeReleasePhone(none.outcome, 'sans_adresse')).toMatch(/aucun e-mail : le compte n a pas d adresse valide/);
  });

  it('MINEUR-1 : adresse jamais prouvee : numero libere, AUCUN e-mail (adresse_non_prouvee), dit a l exploitant', async () => {
    const r = await releasePhone(fakeDb([SITE_UNPROVEN_MAIL]).db, { phone: SITE_UNPROVEN_MAIL.phone, ...exec });
    expect(r.outcome.status).toBe('released');
    expect(r.notice).toBeNull();
    expect(r.skipped).toBe('adresse_non_prouvee');
    expect(describeReleasePhone(r.outcome, 'adresse_non_prouvee', 'remis_a_zero')).toMatch(/aucun e-mail : l adresse du compte n a jamais ete prouvee/);
  });

  it('ligne perdue entre le verrou et l UPDATE : erreur, ROLLBACK, aucun audit', async () => {
    const { db, calls } = fakeDb([SITE], { lostRow: true });
    await expect(releasePhone(db, { phone: SITE.phone, ...exec })).rejects.toThrow(/a change pendant la transaction/);
    expect(calls.some((c) => c.sql.startsWith('INSERT INTO audit_log'))).toBe(false);
    expect(calls[calls.length - 1].sql).toBe('ROLLBACK');
  });

  it('erreur SQL : ROLLBACK puis erreur d origine ; ROLLBACK en echec signale sans masquer l erreur', async () => {
    const write = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const a = fakeDb([SITE], { failOn: /^DELETE/ });
      await expect(releasePhone(a.db, { phone: SITE.phone, ...exec })).rejects.toThrow('boom');
      expect(a.verbs().slice(-1)).toEqual(['ROLLBACK']);
      const b = fakeDb([SITE], { failOn: /^DELETE/, failRollback: true });
      await expect(releasePhone(b.db, { phone: SITE.phone, ...exec })).rejects.toThrow('boom');
      expect(write).toHaveBeenCalledWith(expect.stringMatching(/ROLLBACK en echec/));
    } finally {
      write.mockRestore();
    }
  });
});

describe('validation des entrees', () => {
  it.each([
    [{ phone: '+237690000001', execute: true, ticket: 'T-1' }, /--operator requis/],
    [{ phone: '+237690000001', execute: true, operator: 'SK' }, /--ticket requis/],
    [{ phone: '+237690000001', execute: true, operator: 'a@b.cm', ticket: 'T-1' }, /--operator requis/],
    [{ phone: '+237690000001', execute: true, operator: 'SK', ticket: 'avec espace' }, /--ticket requis/],
    [{ phone: '+237690000001', execute: true, operator: 'SK', ticket: 'x' }, /--ticket requis/],
    [{ phone: '+237690000001', execute: true, operator: 'SK', ticket: 'SUP-690000001' }, /ne doivent pas contenir le numero/],
    [{ phone: '+237690000001', execute: true, operator: 'SK 69 00 00 001', ticket: 'T-1' }, /ne doivent pas contenir le numero/],
  ])('refus usage %#', (input, msg) => {
    let e: ReleasePhoneError | undefined;
    try {
      parseReleasePhoneInput(input);
    } catch (x) {
      e = x as ReleasePhoneError;
    }
    expect(e?.code).toBe('usage');
    expect(e?.message).toMatch(msg);
  });

  it('numero invalide : refus invalid_phone ; numero avec espaces : normalise', () => {
    expect(() => parseReleasePhoneInput({ phone: '690', execute: false })).toThrow(expect.objectContaining({ code: 'invalid_phone' }));
    expect(() => parseReleasePhoneInput({ phone: 'libere:abc', execute: false })).toThrow(expect.objectContaining({ code: 'invalid_phone' }));
    expect(parseReleasePhoneInput({ phone: ' +237 690 000 001 ', execute: true, operator: ' SK ', ticket: ' SUP-1 ' })).toEqual({ phone: '+237690000001', operator: 'SK', ticket: 'SUP-1' });
    expect(parseReleasePhoneInput({ phone: '+237690000001', execute: false, operator: 'SK' })).toEqual({ phone: '+237690000001', operator: null, ticket: null });
  });

  it('format de ticket', () => {
    for (const ok of ['SUP-1', 'ZD#4521', 'ticket_2026.12/09']) expect(ok).toMatch(TICKET);
    for (const ko of ['-x', 'a', 'a b', 'a@b.cm', 'x'.repeat(65)]) expect(ko).not.toMatch(TICKET);
  });
});

describe('options de la ligne de commande', () => {
  it('essai a blanc, puis execution complete', () => {
    expect(parseReleasePhoneArgs(['--phone', '+237690000001'])).toEqual({ phone: '+237690000001', execute: false });
    expect(parseReleasePhoneArgs(['--phone', '+237690000001', '--execute', '--operator', 'SK', '--ticket', 'SUP-1'])).toEqual({ phone: '+237690000001', execute: true, operator: 'SK', ticket: 'SUP-1' });
  });
  it.each([
    [[], /--phone requis/],
    [['--phone'], /valeur manquante apres --phone/],
    [['--phone', '--execute'], /valeur manquante/],
    [['--phone', '+237690000001', '--execute'], /--operator requis/],
    [['--phone', '+237690000001', '--execute', '--operator', 'SK'], /--ticket requis/],
    [['--phone', '+237690000001', '--phone', '+237690000002'], /option --phone repetee/],
    [['--phone', '+237690000001', '--apply'], /option inconnue : --apply/],
    [['+237690000001'], /option inconnue : \(valeur sans option\)/],
  ])('refus %#', (argv, msg) => {
    expect(() => parseReleasePhoneArgs(argv as string[])).toThrow(msg);
    try {
      parseReleasePhoneArgs(argv as string[]);
    } catch (e) {
      expect((e as ReleasePhoneError).code).toBe('usage');
    }
  });
});

describe('e-mail auth_phone_released apres le COMMIT', () => {
  const notice = { user_id: SITE.id, email: 'tiers@exemple.cm', lang: 'fr' as const, ticket: 'SUP-1' };
  it('via MessagingService : canal email, adresse, gabarit, reference du ticket, journal SANS numero (recipient_phone "-")', async () => {
    const send = jest.fn().mockResolvedValue({ status: 'envoye' });
    expect(await notifyPhoneReleased({ send }, notice)).toBe('envoye');
    const arg = send.mock.calls[0][0];
    expect(arg).toMatchObject({ channel: 'email', phone: '-', email: 'tiers@exemple.cm', subject: AUTH_EMAILS.auth_phone_released.fr.subject, template_code: 'auth_phone_released', lang: 'fr', user_id: SITE.id });
    expect(arg.text).toContain('référence SUP-1');
    expect(arg.text).not.toMatch(/\{\{|\+237/);
  });

  it('issue de la messagerie : en file ou acceptee = transmis ; echoue ; ignore ; exception = echoue (jamais levee)', async () => {
    expect(await notifyPhoneReleased({ send: jest.fn().mockResolvedValue({ status: 'en_file' }) }, notice)).toBe('envoye');
    expect(await notifyPhoneReleased({ send: jest.fn().mockResolvedValue({ status: 'echoue' }) }, notice)).toBe('echoue');
    expect(await notifyPhoneReleased({ send: jest.fn().mockResolvedValue({ status: 'ignore' }) }, notice)).toBe('ignore');
    const logger = { error: jest.fn() };
    expect(await notifyPhoneReleased({ send: jest.fn().mockRejectedValue(new TypeError('x')) }, notice, logger)).toBe('echoue');
    expect(logger.error).toHaveBeenCalledWith(expect.not.stringContaining('tiers@exemple.cm'));
  });

  it('sans adresse : rien ; production sans connecteur e-mail : rien (aucun envoi reel avant le feu vert du PO) ; production avec connecteur : envoye', async () => {
    const send = jest.fn().mockResolvedValue({ status: 'envoye' });
    const logger = { error: jest.fn() };
    expect(await notifyPhoneReleased({ send }, null)).toBe('sans_adresse');
    expect(await notifyPhoneReleased({ send }, notice, logger, { production: true, emailProvider: 'simulator' })).toBe('canal_non_branche');
    expect(send).not.toHaveBeenCalled();
    expect(await notifyPhoneReleased({ send }, notice, logger, { production: true, emailProvider: 'connector' })).toBe('envoye');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('textes de repli : ceux du contrat x-emails.auth_phone_released (fr, en), sans numero ni lien', () => {
    const contract = JSON.parse(readFileSync(join(__dirname, '../../../../docs/contracts/auth-mot-de-passe.openapi.json'), 'utf8'));
    const { fr, en, source } = contract['x-emails'][PHONE_RELEASED_EMAIL];
    expect({ fr, en }).toEqual(AUTH_EMAILS.auth_phone_released);
    expect(source).toMatch(/apres le COMMIT/);
    for (const lang of ['fr', 'en'] as const) {
      expect(AUTH_EMAILS.auth_phone_released[lang].text).toContain('{{ticket}}');
      expect(AUTH_EMAILS.auth_phone_released[lang].text).not.toMatch(/\{\{(phone|link)\}\}|https?:/);
    }
  });

  it('tous les textes de l operateur : jamais le numero en clair', () => {
    for (const n of ['envoye', 'echoue', 'ignore', 'sans_adresse', 'adresse_non_prouvee', 'canal_non_branche'] as const)
      expect(describeReleasePhone({ status: 'released', user_id: SITE.id, phone_masked: '+23769••••01', email_masked: null, origin: 'site', phone_verified: false, email_verified: false, account_status: 'actif', deleted: false, created_at: CREATED, otp_codes: 0, released_as: `libere:${SITE.id}` }, n)).not.toContain('+237690000001');
  });
});

describe('MAJEUR-1 : compteurs de code du numero libere remis a zero apres le COMMIT', () => {
  const PHONE = '+237690000001';
  it('Redis : les six cles du numero supprimees', async () => {
    const del = jest.fn().mockResolvedValue(undefined);
    expect(await resetOtpCounters({ backend: 'redis', del }, PHONE)).toBe('remis_a_zero');
    expect(del.mock.calls.map((c) => c[0])).toEqual([`otp:req:${PHONE}`, `otp:reqday:${PHONE}`, `otp:verday:${PHONE}`, `otp:fail:${PHONE}`, `otp:lvl:${PHONE}`, `otp:lock:${PHONE}`]);
  });
  it('sans Redis : hors de portee (memoire de l API), rien tente ; Redis en erreur : echec, journal sans numero, jamais leve', async () => {
    const del = jest.fn();
    expect(await resetOtpCounters({ backend: 'memory', del }, PHONE)).toBe('memoire_locale');
    expect(del).not.toHaveBeenCalled();
    const logger = { error: jest.fn() };
    expect(await resetOtpCounters({ backend: 'redis', del: jest.fn().mockRejectedValue(new Error(`ECONNREFUSED ${PHONE}`)) }, PHONE, logger)).toBe('echec');
    expect(logger.error).toHaveBeenCalledWith(expect.not.stringContaining('690000001'));
  });
  it('liste fermee : toutes les cles par numero des routes de code de auth.service.ts, et seulement elles', () => {
    const src = readFileSync(join(__dirname, 'auth.service.ts'), 'utf8');
    const used = new Set([...src.matchAll(/`(otp:[a-z]+:)\$\{phone\}`/g)].map((m) => m[1]));
    expect(used.size).toBeGreaterThanOrEqual(6);
    expect([...used].sort()).toEqual([...OTP_PHONE_COUNTER_PREFIXES].sort());
    expect(otpCounterKeys('+2376')).toHaveLength(6);
  });
  it('sortie : remis a zero, ou ce qui reste a faire ; jamais le numero', () => {
    const o = { status: 'released' as const, user_id: SITE.id, phone_masked: '+23769••••01', email_masked: null, origin: 'site', phone_verified: false, email_verified: false, account_status: 'actif', deleted: false, created_at: CREATED, otp_codes: 0, released_as: `libere:${SITE.id}` };
    expect(describeReleasePhone(o, 'envoye', 'remis_a_zero')).toMatch(/compteurs de code remis a zero/);
    expect(describeReleasePhone(o, 'envoye', 'echec')).toMatch(/NON remis a zero \(Redis injoignable\) ; a faire : supprimer les cles/);
    expect(describeReleasePhone(o, 'envoye', 'memoire_locale')).toMatch(/NON remis a zero : pas de Redis.*redemarrer l API/);
    for (const c of ['remis_a_zero', 'echec', 'memoire_locale'] as const) expect(describeReleasePhone(o, 'sans_adresse', c)).not.toContain('690000001');
  });
});
