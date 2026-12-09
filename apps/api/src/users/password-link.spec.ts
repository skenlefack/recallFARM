/**
 * Commande d'exploitation accounts:password-link (D-13, ADR-020 O) : simulation par defaut, validation stricte, reservee aux comptes de
 * plateforme, jeton jamais dans l'audit, lien rendu une seule fois. Client SQL simule ; la requete reelle est couverte par
 * test/auth-password.e2e-spec.ts (commande lancee pour de vrai sur une base jetable).
 */
import { createHash } from 'crypto';
import { LINK_TTL_S } from './link-tokens';
import { describePasswordLink, issuePasswordLink, linkBaseOf, parsePasswordLinkArgs, parsePasswordLinkInput, PasswordLinkError } from './password-link';
import { SqlClient } from './set-email';

interface Row {
  id: string;
  phone: string;
  email: string | null;
  account_status: string;
  platform_roles: string[];
  has_password: boolean;
  phone_verified?: boolean;
  deleted_at?: Date | null;
}

const ADMIN: Row = { id: 'a0000000-0000-4000-8000-000000000001', phone: '+237690000001', email: 'Admin@Exemple.cm', account_status: 'actif', platform_roles: ['platform_admin'], has_password: false, phone_verified: true };
const UNPROVEN: Row = { id: 'f1000000-0000-4000-8000-000000000006', phone: '+237690000006', email: null, account_status: 'actif', platform_roles: ['platform_admin'], has_password: false, phone_verified: false };
const FARMER: Row = { id: 'b0000000-0000-4000-8000-000000000002', phone: '+237690000002', email: null, account_status: 'actif', platform_roles: [], has_password: false };
const SUSPENDED: Row = { id: 'c0000000-0000-4000-8000-000000000003', phone: '+237690000003', email: null, account_status: 'suspendu', platform_roles: ['ops'], has_password: true };
const TWIN_A: Row = { id: 'd0000000-0000-4000-8000-000000000004', phone: '+237690000004', email: 'Jumeau@Exemple.cm', account_status: 'actif', platform_roles: ['ops'], has_password: false };
const TWIN_B: Row = { id: 'e0000000-0000-4000-8000-000000000005', phone: '+237690000005', email: 'jumeau@exemple.cm', account_status: 'actif', platform_roles: ['ops'], has_password: false };

function fakeDb(rows: Row[], opts: { open?: number; failOn?: RegExp; failRollback?: boolean } = {}) {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const db: SqlClient = {
    query: async <R>(sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      const res = (r: unknown[]) => ({ rows: r as R[], rowCount: r.length });
      if (opts.failOn?.test(sql)) throw new Error('boom');
      if (sql === 'ROLLBACK' && opts.failRollback) throw new Error('rollback boom');
      if (sql.startsWith('SELECT id, phone, email, account_status')) {
        const byPhone = sql.includes('phone = $1');
        return res(rows.filter((r) => !r.deleted_at && (byPhone ? r.phone === params?.[0] : r.email?.toLowerCase() === params?.[0])));
      }
      if (sql.startsWith('SELECT count(*)')) return res([{ n: opts.open ?? 0 }]);
      if (sql.startsWith('INSERT INTO auth_link_tokens')) return res([{ id: 'f0000000-0000-4000-8000-0000000000aa', expires_at: new Date('2026-12-06T10:30:00Z') }]);
      return res([]);
    },
  };
  return { db, calls, verbs: () => calls.map((c) => c.sql.split(' ')[0]) };
}

const BASE = 'https://app.exemple.test';
const input = (over: Record<string, unknown> = {}) => ({ phone: ADMIN.phone, ttlMin: 30, execute: false, ...over });
const refusal = async (p: Promise<unknown>): Promise<PasswordLinkError> => (await p.then(() => null, (e: PasswordLinkError) => e)) as PasswordLinkError;

describe('simulation (par defaut)', () => {
  it('compte de plateforme trouve : masques, roles, mot de passe pose ou non ; rien ecrit, aucun jeton, ROLLBACK', async () => {
    const { db, calls, verbs } = fakeDb([ADMIN], { open: 2 });
    const o = await issuePasswordLink(db, input(), BASE);
    expect(o).toEqual({ status: 'dry_run', user_id: ADMIN.id, phone_masked: '+23769••••01', email_masked: 'A***@E***.cm', roles: ['platform_admin'], has_password: false, phone_verified: true, ttl_min: 30, open_links: 2 });
    expect(verbs()).toEqual(['BEGIN', 'SELECT', 'SELECT', 'ROLLBACK']);
    expect(calls.some((c) => /^(INSERT|UPDATE)/.test(c.sql))).toBe(false);
    const text = describePasswordLink(o);
    expect(text).toContain('SIMULATION');
    expect(text).toContain('2 lien(s) ouvert(s) revoque(s)');
    expect(text).not.toContain('#t=');
  });

  it('par adresse (casse sans effet) ; compte sans adresse', async () => {
    const { db } = fakeDb([ADMIN, { ...FARMER, platform_roles: ['ops'] }]);
    expect((await issuePasswordLink(db, { email: ' ADMIN@exemple.CM ', ttlMin: 30, execute: false }, BASE)).user_id).toBe(ADMIN.id);
    const o = await issuePasswordLink(db, input({ phone: FARMER.phone }), BASE);
    expect(o.email_masked).toBeNull();
    expect(describePasswordLink(o)).toContain('sans adresse');
  });
});

describe('--execute', () => {
  it('une transaction : verrou, liens ouverts revoques, jeton operator (hache), audit sans jeton ni identifiant ; le lien n est rendu qu une fois', async () => {
    const { db, calls, verbs } = fakeDb([ADMIN], { open: 1 });
    const o = await issuePasswordLink(db, input({ execute: true, operator: ' Ops Un ', ttlMin: 45 }), BASE);
    expect(verbs()).toEqual(['BEGIN', 'SELECT', 'SELECT', 'UPDATE', 'INSERT', 'INSERT', 'COMMIT']);
    expect(calls[1].sql).toMatch(/FOR UPDATE$/);
    const insert = calls.find((c) => c.sql.startsWith('INSERT INTO auth_link_tokens'));
    const token = (o.link as string).split('#t=')[1];
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(o.link).toBe(`${BASE}/compte/nouveau-mot-de-passe#t=${token}`);
    // Le jeton n'est stocke que haché (SHA-256), avec l'operateur et la duree demandee.
    expect(insert?.params).toEqual([ADMIN.id, createHash('sha256').update(token).digest('hex'), 'Ops Un', 45]);
    expect(insert?.sql).toContain("'operator'");
    const audit = calls.find((c) => c.sql.startsWith('INSERT INTO audit_log'));
    expect(JSON.parse(audit?.params?.[1] as string)).toEqual({ field: 'password', action: 'reset_link_issued', source: 'accounts:password-link', operator: 'Ops Un', ttl_min: 45, token_id: 'f0000000-0000-4000-8000-0000000000aa' });
    expect(JSON.stringify(calls.filter((c) => c.sql.startsWith('INSERT INTO audit_log')))).not.toContain(token);
    expect(o).toMatchObject({ status: 'issued', ttl_min: 45, open_links: 1, token_id: 'f0000000-0000-4000-8000-0000000000aa' });
    const text = describePasswordLink(o);
    expect(text).toContain('2026-12-06T10:30:00.000Z');
    expect(text).toContain('1 lien(s) precedent(s) revoque(s)');
    expect(text.split('\n')[2]).toBe(o.link);
    expect(text).toContain('ne sera plus affiche');
  });

  it('sans liens ouverts : pas de mention de revocation', async () => {
    const { db } = fakeDb([ADMIN]);
    expect(describePasswordLink(await issuePasswordLink(db, input({ execute: true, operator: 'Ops Un' }), BASE))).not.toContain('revoque');
    expect(describePasswordLink(await issuePasswordLink(db, input(), BASE))).not.toContain('revoque');
  });
});

describe('--attest-phone (compte de plateforme dont le numero n a jamais ete prouve par un code)', () => {
  it('simulation : dit que la connexion repondra 403 et qu --attest-phone est necessaire ; compte prouve : dit que la connexion sera possible', async () => {
    const { db } = fakeDb([UNPROVEN, ADMIN]);
    const text = describePasswordLink(await issuePasswordLink(db, input({ phone: UNPROVEN.phone }), BASE));
    expect(text).toContain('numero jamais prouve');
    expect(text).toContain('--attest-phone');
    expect(describePasswordLink(await issuePasswordLink(db, input(), BASE))).toContain('numero deja prouve');
  });

  it('--execute --attest-phone : phone_verified_at pose dans la meme transaction, audit attested_phone + operateur, sortie qui le dit', async () => {
    const { db, calls, verbs } = fakeDb([UNPROVEN]);
    const o = await issuePasswordLink(db, input({ phone: UNPROVEN.phone, execute: true, operator: 'Ops Un', attestPhone: true }), BASE);
    expect(verbs()).toEqual(['BEGIN', 'SELECT', 'SELECT', 'UPDATE', 'UPDATE', 'INSERT', 'INSERT', 'COMMIT']);
    const att = calls.find((c) => c.sql.startsWith('UPDATE users SET phone_verified_at = now()'));
    expect(att?.sql).toContain('phone_verified_at IS NULL');
    expect(att?.params).toEqual([UNPROVEN.id]);
    const audit = JSON.parse(calls.find((c) => c.sql.startsWith('INSERT INTO audit_log'))?.params?.[1] as string);
    expect(audit).toMatchObject({ operator: 'Ops Un', attested_phone: true, action: 'reset_link_issued' });
    expect(o).toMatchObject({ phone_verified: true, phone_attested: true });
    expect(describePasswordLink(o)).toContain('ATTESTE');
  });

  it('sans l option : aucune ecriture sur users, sortie qui avertit du 403 ; compte deja prouve : rien a attester (attested_phone false)', async () => {
    const plain = fakeDb([UNPROVEN]);
    const o = await issuePasswordLink(plain.db, input({ phone: UNPROVEN.phone, execute: true, operator: 'Ops Un' }), BASE);
    expect(plain.calls.some((c) => c.sql.startsWith('UPDATE users'))).toBe(false);
    expect(JSON.parse(plain.calls.find((c) => c.sql.startsWith('INSERT INTO audit_log'))?.params?.[1] as string)).not.toHaveProperty('attested_phone');
    expect(o.phone_verified).toBe(false);
    expect(describePasswordLink(o)).toContain('403');
    const proven = fakeDb([ADMIN]);
    const p = await issuePasswordLink(proven.db, input({ execute: true, operator: 'Ops Un', attestPhone: true }), BASE);
    expect(proven.calls.some((c) => c.sql.startsWith('UPDATE users'))).toBe(false);
    expect(JSON.parse(proven.calls.find((c) => c.sql.startsWith('INSERT INTO audit_log'))?.params?.[1] as string)).toMatchObject({ attested_phone: false });
    expect(p).toMatchObject({ phone_verified: true, phone_attested: false });
  });

  it('refuse (usage, code 64) sans --execute, et reste reservee aux comptes de plateforme', async () => {
    expect(() => parsePasswordLinkArgs(['--phone', '+237690000006', '--attest-phone'])).toThrow(/--attest-phone exige/);
    expect(parsePasswordLinkArgs(['--phone', '+237690000006', '--execute', '--operator', 'Ops Un', '--attest-phone'])).toMatchObject({ attestPhone: true, execute: true });
    expect(() => parsePasswordLinkInput({ phone: ADMIN.phone, ttlMin: 30, execute: false, attestPhone: true })).toThrow(/--attest-phone exige/);
    const { db, calls } = fakeDb([FARMER]);
    const e = await refusal(issuePasswordLink(db, input({ phone: FARMER.phone, execute: true, operator: 'Ops Un', attestPhone: true }), BASE));
    expect(e.code).toBe('not_platform_account');
    expect(calls.some((c) => /^(INSERT|UPDATE)/.test(c.sql))).toBe(false);
  });

  it('MINEUR-5 (revue BE-16) : refuse --attest-phone pour un compte dont users.phone n est pas E.164 (libere:, supprime:), rien ecrit ; sans l option le lien reste possible', async () => {
    for (const phone of [`libere:${UNPROVEN.id}`, `supprime:${UNPROVEN.id}`]) {
      const row = { ...UNPROVEN, phone, email: 'ops.libere@exemple.cm' };
      const { db, calls } = fakeDb([row]);
      const e = await refusal(issuePasswordLink(db, input({ phone: undefined, email: 'ops.libere@exemple.cm', execute: true, operator: 'Ops Un', attestPhone: true }), BASE));
      expect(e).toBeInstanceOf(PasswordLinkError);
      expect(e.code).toBe('invalid_phone');
      expect(e.message).toMatch(/hors format E\.164.*--attest-phone impossible/);
      expect(calls.some((c) => /^(INSERT|UPDATE)/.test(c.sql))).toBe(false);
      expect(calls[calls.length - 1].sql).toBe('ROLLBACK');
      const plain = fakeDb([row]);
      const o = await issuePasswordLink(plain.db, input({ phone: undefined, email: 'ops.libere@exemple.cm', execute: true, operator: 'Ops Un' }), BASE);
      expect(o.status).toBe('issued');
    }
  });
});

describe('refus (code 2)', () => {
  it.each([
    ['numero invalide', input({ phone: '0690' }), 'invalid_phone'],
    ['adresse invalide', { email: 'pas une adresse', ttlMin: 30, execute: false }, 'invalid_email'],
    ['aucun compte (numero)', input({ phone: '+237699999999' }), 'no_account'],
    ['aucun compte (adresse)', { email: 'inconnu@exemple.cm', ttlMin: 30, execute: false }, 'no_account'],
    ['compte suspendu', input({ phone: SUSPENDED.phone }), 'account_inactive'],
    ['compte sans role de plateforme (Q-MDP-03)', input({ phone: FARMER.phone }), 'not_platform_account'],
    ['deux comptes pour une adresse', { email: 'jumeau@exemple.cm', ttlMin: 30, execute: false }, 'no_account'],
    ['compte supprime', input({ phone: '+237690000009' }), 'no_account'],
  ])('%s', async (_name, i, code) => {
    const gone: Row = { ...ADMIN, id: 'g', phone: '+237690000009', deleted_at: new Date() };
    const { db, calls, verbs } = fakeDb([ADMIN, FARMER, SUSPENDED, TWIN_A, TWIN_B, gone]);
    const e = await refusal(issuePasswordLink(db, { ...i, execute: true, operator: 'Ops Un' } as never, BASE));
    expect(e).toBeInstanceOf(PasswordLinkError);
    expect(e.code).toBe(code);
    const v = verbs();
    if (code === 'invalid_phone' || code === 'invalid_email') expect(v).toEqual([]);
    else expect([v[0], v[v.length - 1]]).toEqual(['BEGIN', 'ROLLBACK']);
    expect(calls.some((c) => /^(INSERT|UPDATE)/.test(c.sql))).toBe(false);
  });

  it('un refus ne rend ni le numero ni l adresse en clair', async () => {
    const { db } = fakeDb([]);
    const e = await refusal(issuePasswordLink(db, { email: 'secret.perso@exemple.cm', ttlMin: 30, execute: false }, BASE));
    expect(e.message).not.toContain('secret.perso');
    const p = await refusal(issuePasswordLink(db, input({ phone: '+237690111222' }), BASE));
    expect(p.message).not.toContain('+237690111222');
  });

  it('erreur SQL : ROLLBACK puis l erreur d origine ; un ROLLBACK en echec ne la remplace pas', async () => {
    const { db, verbs } = fakeDb([ADMIN], { failOn: /^INSERT INTO auth_link_tokens/ });
    await expect(issuePasswordLink(db, input({ execute: true, operator: 'Ops Un' }), BASE)).rejects.toThrow('boom');
    expect(verbs()).toContain('ROLLBACK');
    const write = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const again = fakeDb([ADMIN], { failOn: /^INSERT INTO auth_link_tokens/, failRollback: true });
    await expect(issuePasswordLink(again.db, input({ execute: true, operator: 'Ops Un' }), BASE)).rejects.toThrow('boom');
    expect(write).toHaveBeenCalledWith(expect.stringContaining('ROLLBACK en echec'));
    write.mockRestore();
  });
});

describe('usage (code 64)', () => {
  const usage = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      return e as PasswordLinkError;
    }
    return null;
  };

  it('arguments : un seul identifiant, options inconnues ou repetees, valeurs manquantes, --operator avec --execute, --ttl-min borne', () => {
    expect(parsePasswordLinkArgs(['--phone', '+237690000001'])).toEqual({ phone: '+237690000001', ttlMin: 30, execute: false });
    expect(parsePasswordLinkArgs(['--email', 'a@b.cm', '--ttl-min', '5', '--execute', '--operator', 'Ops Un'])).toEqual({ email: 'a@b.cm', ttlMin: 5, execute: true, operator: 'Ops Un' });
    for (const argv of [
      [],
      ['--phone', '+237690000001', '--email', 'a@b.cm'],
      ['--phone', '+237690000001', '--phone', '+237690000002'],
      ['--phone'],
      ['--phone', '--execute'],
      ['--phone', '+237690000001', '--execute'],
      ['--phone', '+237690000001', '--ttl-min', 'abc'],
      ['--phone', '+237690000001', '--ttl-min', '-5'],
      ['--phone', '+237690000001', '--bogus'],
      ['+237690000001'],
      ['--email', 'a@b.cm', '--operator'],
    ]) {
      const e = usage(() => parsePasswordLinkArgs(argv));
      expect(e).toBeInstanceOf(PasswordLinkError);
      expect(e?.code).toBe('usage');
    }
    expect(usage(() => parsePasswordLinkArgs(['--phone', '+237690000001', '--bogus-secret']))?.message).toContain('--bogus-secret');
    expect(usage(() => parsePasswordLinkArgs(['+237690000001']))?.message).not.toContain('+237690000001');
  });

  it('duree : 5 a 60 minutes (contrat x-link-tokens), defaut 30', () => {
    expect(LINK_TTL_S).toMatchObject({ password_reset_operator_min: 300, password_reset_operator_default: 1800, password_reset_operator_max: 3600 });
    for (const ttlMin of [4, 61, 0, 1.5, Number.NaN]) expect(usage(() => parsePasswordLinkInput({ phone: ADMIN.phone, ttlMin, execute: false }))?.code).toBe('usage');
    for (const ttlMin of [5, 30, 60]) expect(parsePasswordLinkInput({ phone: ADMIN.phone, ttlMin, execute: false })).toMatchObject({ kind: 'phone' });
  });

  it('--operator : 2 a 64 caracteres, jamais une adresse', () => {
    for (const operator of [undefined, '', 'x', 'a'.repeat(65), 'ops@exemple.cm']) {
      expect(usage(() => parsePasswordLinkInput({ phone: ADMIN.phone, ttlMin: 30, execute: true, operator }))?.code).toBe('usage');
    }
    expect(parsePasswordLinkInput({ phone: ADMIN.phone, ttlMin: 30, execute: true, operator: 'Aïssatou K.' }).operator).toBe('Aïssatou K.');
  });

  it('PUBLIC_APP_URL : requis, https en production', () => {
    expect(linkBaseOf('https://app.exemple.test/', true)).toBe('https://app.exemple.test');
    expect(linkBaseOf('http://localhost:8080', false)).toBe('http://localhost:8080');
    for (const [raw, prod] of [[undefined, false], ['', true], ['   ', false], ['ftp://x.test', false], ['http://app.exemple.test', true], ['app.exemple.test', false]] as const) {
      expect(usage(() => linkBaseOf(raw, prod))?.code).toBe('usage');
    }
  });
});
