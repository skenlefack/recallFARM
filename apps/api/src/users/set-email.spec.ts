/**
 * Commande d'exploitation accounts:set-email : simulation par defaut, validation stricte, unicite insensible a la casse, ligne
 * d'audit sans l'adresse, jamais l'adresse en clair dans la sortie. Client SQL simule (la requete reelle est couverte par
 * test/accounts-set-email.e2e-spec.ts sur une base jetable).
 */
import { describeOutcome, parseSetEmailArgs, setAccountEmail, SetEmailError, SqlClient } from './set-email';

interface Row {
  id: string;
  phone: string;
  email: string | null;
  deleted_at?: Date | null;
}

function fakeDb(rows: Row[], opts: { uniqueViolationOnUpdate?: boolean } = {}) {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const db: SqlClient = {
    query: async <R>(sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      const res = (r: unknown[]) => ({ rows: r as R[], rowCount: r.length });
      if (/^SELECT id, email FROM users WHERE phone = \$1 AND deleted_at IS NULL FOR UPDATE$/.test(sql))
        return res(rows.filter((r) => r.phone === params?.[0] && !r.deleted_at).map(({ id, email }) => ({ id, email })));
      if (/^SELECT id FROM users WHERE lower\(email\) = \$1 AND id <> \$2 LIMIT 1$/.test(sql))
        return res(rows.filter((r) => r.email?.toLowerCase() === params?.[0] && r.id !== params?.[1]).map(({ id }) => ({ id })));
      if (sql.startsWith('UPDATE users SET email')) {
        if (opts.uniqueViolationOnUpdate) throw Object.assign(new Error('duplicate key value violates unique constraint "users_email_key"'), { code: '23505' });
        const r = rows.find((x) => x.id === params?.[1]);
        if (r) r.email = params?.[0] as string;
        return res([]);
      }
      return res([]);
    },
  };
  return { db, calls, sqls: () => calls.map((c) => c.sql.split(' ')[0]) };
}

const ADMIN = { id: 'a0000000-0000-4000-8000-000000000001', phone: '+237690000001', email: null };
const OTHER = { id: 'b0000000-0000-4000-8000-000000000002', phone: '+237690000002', email: 'deja@prise.cm' };
const GONE = { id: 'c0000000-0000-4000-8000-000000000003', phone: '+237690000003', email: 'ancien@compte.cm', deleted_at: new Date() };

const refusal = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: unknown) => (e instanceof SetEmailError ? e.code : `inattendu: ${String(e)}`),
  );

describe('accounts:set-email', () => {
  it('simulation par defaut : rien ecrit (ROLLBACK), adresse normalisee montree EN CLAIR a l operateur pour verifier l orthographe', async () => {
    const { db, sqls } = fakeDb([{ ...ADMIN }]);
    const o = await setAccountEmail(db, { phone: '+237 690 000 001', email: '  Serge.K@Mail-Exemple.CM ', execute: false });
    expect(o).toEqual({ status: 'dry_run', user_id: ADMIN.id, phone_masked: '+23769••••01', email_masked: 's***@m***.cm', previous_masked: null, email_to_check: 'serge.k@mail-exemple.cm' });
    expect(sqls()).toEqual(['BEGIN', 'SELECT', 'SELECT', 'ROLLBACK']);
    const line = describeOutcome(o);
    expect(line).toContain('SIMULATION');
    expect(line).toContain("recevrait l'adresse serge.k@mail-exemple.cm : verifiez l'orthographe");
    expect(line).toContain('--execute --operator');
  });

  it('C25 (ADR-022) : un changement d adresse remet la preuve de l adresse a NULL (email_verified_at), dans la meme requete que l adresse', async () => {
    const { db, calls } = fakeDb([{ ...OTHER, id: 'd0000000-0000-4000-8000-000000000004', phone: '+237690000004', email: 'ancienne@ferme.cm' }]);
    const o = await setAccountEmail(db, { phone: '+237690000004', email: 'nouvelle@ferme.cm', execute: true, operator: 'ops' });
    expect(o.status).toBe('updated');
    const update = calls.find((c) => c.sql.startsWith('UPDATE users SET email'));
    expect(update?.sql).toBe('UPDATE users SET email = $1, email_verified_at = NULL, updated_at = now() WHERE id = $2');
    const audit = calls.find((c) => c.sql.startsWith('INSERT INTO audit_log'));
    expect(JSON.parse(audit?.params?.[1] as string)).toMatchObject({ field: 'email', proof_cleared: true });
  });

  it('--execute sans --operator valide : refuse avant toute requete', async () => {
    const { db, calls } = fakeDb([{ ...ADMIN }]);
    for (const operator of [undefined, '', 'x', 'a@b.cm', 'nom\ninjecte', 'z'.repeat(65)])
      expect(await refusal(setAccountEmail(db, { phone: ADMIN.phone, email: 'a@b.cm', execute: true, operator }))).toBe('usage');
    expect(calls).toEqual([]);
    expect(await refusal(setAccountEmail(db, { phone: ADMIN.phone, email: 'a@b.cm', execute: true, operator: 'Élodie N.' }))).toBe('ok');
  });

  it('--execute : adresse en minuscules, ligne d audit sans adresse ni numero, COMMIT', async () => {
    const rows = [{ ...ADMIN }];
    const { db, calls, sqls } = fakeDb(rows);
    const o = await setAccountEmail(db, { phone: ADMIN.phone, email: 'Serge.K@Mail-Exemple.CM', execute: true, operator: 'ops-1' });
    expect(o.status).toBe('updated');
    expect(rows[0].email).toBe('serge.k@mail-exemple.cm');
    expect(sqls()).toEqual(['BEGIN', 'SELECT', 'SELECT', 'UPDATE', 'UPDATE', 'INSERT', 'COMMIT']);
    const audit = calls.find((c) => c.sql.startsWith('INSERT INTO audit_log'));
    expect(audit?.sql).toContain("'users', $1, 'update', NULL, 'exploitation'");
    expect(audit?.params).toEqual([ADMIN.id, JSON.stringify({ field: 'email', replaced: false, proof_cleared: true, source: 'accounts:set-email', operator: 'ops-1' })]);
    expect(JSON.stringify(audit)).not.toMatch(/serge|690000001/i);
    expect(o.email_to_check).toBeUndefined();
    expect(describeOutcome(o)).toBe(`accounts:set-email : compte ${ADMIN.id} (+23769••••01) -> s***@m***.cm, ligne d'audit ecrite`);
  });

  it('remplacement : l ancienne adresse n apparait que masquee', async () => {
    const { db, calls } = fakeDb([{ ...ADMIN, email: 'vieux@ancien.org' }]);
    const o = await setAccountEmail(db, { phone: ADMIN.phone, email: 'neuf@nouveau.cm', execute: true, operator: 'ops-1' });
    expect(o.previous_masked).toBe('v***@a***.org');
    expect(describeOutcome(o)).toContain('(remplace v***@a***.org)');
    expect(calls.find((c) => c.sql.startsWith('INSERT'))?.params?.[1]).toBe(JSON.stringify({ field: 'email', replaced: true, proof_cleared: true, source: 'accounts:set-email', operator: 'ops-1' }));
  });

  it('meme adresse (casse comprise) : rien a faire, rien ecrit', async () => {
    const { db, sqls } = fakeDb([{ ...ADMIN, email: 'serge@exemple.cm' }]);
    const o = await setAccountEmail(db, { phone: ADMIN.phone, email: 'SERGE@exemple.cm', execute: true, operator: 'ops-1' });
    expect(o.status).toBe('unchanged');
    expect(sqls()).toEqual(['BEGIN', 'SELECT', 'SELECT', 'ROLLBACK']);
    expect(describeOutcome(o)).toContain("a deja l'adresse s***@e***.cm");
  });

  it('adresse deja prise par un autre compte, sans egard a la casse, comptes supprimes compris : refus', async () => {
    const { db, sqls } = fakeDb([{ ...ADMIN }, { ...OTHER }, { ...GONE }]);
    expect(await refusal(setAccountEmail(db, { phone: ADMIN.phone, email: 'DEJA@Prise.cm', execute: true, operator: 'ops-1' }))).toBe('email_taken');
    expect(await refusal(setAccountEmail(db, { phone: ADMIN.phone, email: 'ancien@compte.cm', execute: true, operator: 'ops-1' }))).toBe('email_taken');
    expect(sqls().filter((s) => s === 'UPDATE')).toEqual([]);
    expect(sqls().filter((s) => s === 'ROLLBACK')).toHaveLength(2);
  });

  it('course entre deux operateurs : la contrainte UNIQUE donne email_taken, ROLLBACK', async () => {
    const { db, sqls } = fakeDb([{ ...ADMIN }], { uniqueViolationOnUpdate: true });
    const err = await setAccountEmail(db, { phone: ADMIN.phone, email: 'x@y.cm', execute: true, operator: 'ops-1' }).catch((e: SetEmailError) => e);
    expect(err).toBeInstanceOf(SetEmailError);
    expect((err as SetEmailError).code).toBe('email_taken');
    expect((err as SetEmailError).message).not.toContain('x@y.cm');
    expect(sqls().slice(-1)).toEqual(['ROLLBACK']);
  });

  it('ROLLBACK en echec : signale sur stderr, l erreur d origine remonte quand meme', async () => {
    const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const db: SqlClient = {
        query: async <R>(sql: string) => {
          if (sql.startsWith('SELECT')) throw new Error('connexion perdue');
          if (sql === 'ROLLBACK') throw new Error('socket ferme');
          return { rows: [] as R[], rowCount: 0 };
        },
      };
      await expect(setAccountEmail(db, { phone: ADMIN.phone, email: 'x@y.cm', execute: true, operator: 'ops-1' })).rejects.toThrow('connexion perdue');
      expect(stderr.mock.calls.map((c) => String(c[0]))).toEqual(["accounts:set-email : ROLLBACK en echec (Error), erreur d'origine ci-dessous\n"]);
    } finally {
      stderr.mockRestore();
    }
  });

  it('erreur inattendue : ROLLBACK puis l erreur remonte', async () => {
    const db: SqlClient = {
      query: async <R>(sql: string) => {
        if (sql.startsWith('SELECT')) throw new Error('connexion perdue');
        return { rows: [] as R[], rowCount: 0 };
      },
    };
    await expect(setAccountEmail(db, { phone: ADMIN.phone, email: 'x@y.cm', execute: true, operator: 'ops-1' })).rejects.toThrow('connexion perdue');
  });

  it('aucun compte actif (absent ou supprime) : refus, numero masque', async () => {
    const { db } = fakeDb([{ ...GONE }]);
    const err = await setAccountEmail(db, { phone: GONE.phone, email: 'x@y.cm', execute: true, operator: 'ops-1' }).catch((e: SetEmailError) => e);
    expect((err as SetEmailError).code).toBe('no_account');
    expect((err as SetEmailError).message).toBe('aucun compte actif pour +23769••••03');
  });

  it('validation stricte avant toute requete', async () => {
    const { db, calls } = fakeDb([{ ...ADMIN }]);
    for (const email of ['', 'pas-une-adresse', 'Nom <a@b.cm>', 'a..b@c.cm', 'a@b', `${'x'.repeat(250)}@b.cm`])
      expect(await refusal(setAccountEmail(db, { phone: ADMIN.phone, email, execute: true, operator: 'ops-1' }))).toBe('invalid_email');
    for (const phone of ['', '690000001', '+12', 'abc']) expect(await refusal(setAccountEmail(db, { phone, email: 'a@b.cm', execute: true, operator: 'ops-1' }))).toBe('invalid_phone');
    expect(calls).toEqual([]);
  });

  it('arguments : --phone, --email, --execute ; inconnus, repetes ou sans valeur refuses sans afficher de valeur', () => {
    expect(parseSetEmailArgs(['--phone', '+237690000001', '--email', 'a@b.cm'])).toEqual({ phone: '+237690000001', email: 'a@b.cm', execute: false });
    expect(parseSetEmailArgs(['--execute', '--email', 'a@b.cm', '--phone', '+237690000001', '--operator', 'ops-1'])).toEqual({ phone: '+237690000001', email: 'a@b.cm', execute: true, operator: 'ops-1' });
    const usage = (argv: string[]) => {
      try {
        parseSetEmailArgs(argv);
        return 'ok';
      } catch (e) {
        return `${(e as SetEmailError).code}: ${(e as Error).message}`;
      }
    };
    expect(usage([])).toBe('usage: --phone requis');
    expect(usage(['--phone', '+237690000001'])).toBe('usage: --email requis');
    expect(usage(['--phone', '+237690000001', '--email'])).toBe('usage: valeur manquante apres --email');
    expect(usage(['--phone', '--email', 'a@b.cm'])).toBe('usage: valeur manquante apres --phone');
    expect(usage(['--phone', '+1', '--phone', '+2'])).toBe('usage: option --phone repetee');
    expect(usage(['--force'])).toBe('usage: option inconnue : --force');
    expect(usage(['--phone', '+237690000001', '--email', 'a@b.cm', '--execute'])).toBe('usage: --operator requis avec --execute');
    expect(usage(['--phone', '+237690000001', '--email', 'a@b.cm', '--operator'])).toBe('usage: valeur manquante apres --operator');
    expect(usage(['secret@exemple.cm'])).toBe('usage: option inconnue : (valeur sans option)');
  });
});
