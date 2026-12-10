/** Role applicatif a privileges minimaux (revue v7-audit M-A2) : jeu de droits genere et garde de demarrage. */
import type { DataSource } from 'typeorm';
import {
  APPEND_ONLY_MARKER,
  APPEND_ONLY_SERVER_COLUMNS,
  APPEND_ONLY_TABLES,
  DEFINER_FUNCTIONS,
  READ_ONLY_TABLES,
  appRoleGrantsSql,
  assertLeastPrivilegeRole,
  assertRoleName,
  privilegedWindow,
} from './app-role';

const dsReturning = (row: Record<string, unknown>) => ({ query: async () => [row] }) as unknown as DataSource;
const ROLE_OK = { who: 'rf_app', rolsuper: false, rolbypassrls: false, rolcreaterole: false, owned_objects: 0, owned_functions: 0, member_of_owners: null };

describe('appRoleGrantsSql', () => {
  const sql = appRoleGrantsSql('rf_app');

  it('accorde CRUD sur les tables, USAGE/SELECT sur les sequences et les droits par defaut des tables futures', () => {
    expect(sql).toContain("GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO %I");
    expect(sql).toContain('GRANT USAGE, SELECT ON SEQUENCE public.%I TO %I');
    expect(sql).toContain('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I');
    expect(sql).toContain('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO %I');
  });

  it('restreint audit_log et les tables marquees a INSERT + SELECT, typeorm_migrations a SELECT', () => {
    expect(APPEND_ONLY_TABLES).toContain('audit_log');
    expect(sql).toContain("'audit_log'");
    expect(sql).toContain(`LIKE '%${APPEND_ONLY_MARKER}%'`);
    expect(sql).toContain('REVOKE UPDATE, DELETE, TRUNCATE ON public.%I FROM %I');
    expect(sql).toContain("'typeorm_migrations'");
  });

  it('ne donne jamais TRUNCATE, TRIGGER, REFERENCES, ni de droit de DDL, de superutilisateur ou d\'adhesion a un role', () => {
    expect(sql).not.toMatch(/GRANT[^;]*(TRUNCATE|TRIGGER|REFERENCES|ALL PRIVILEGES|CREATE)/i);
    expect(sql).not.toMatch(/SUPERUSER|BYPASSRLS|CREATEROLE/i);
  });

  it('refuse un nom de role qui permettrait une injection', () => {
    for (const bad of ["rf_app'; DROP TABLE users; --", 'Rf App', '', 'a'.repeat(64), 'rf-app']) {
      expect(() => assertRoleName(bad)).toThrow(/nom de role invalide/);
      expect(() => appRoleGrantsSql(bad)).toThrow(/nom de role invalide/);
    }
    expect(assertRoleName('rf_app')).toBe('rf_app');
  });
});

describe('INSERT par colonnes, fonctions SECURITY DEFINER (vague 7 m-2, m-6)', () => {
  const sql = appRoleGrantsSql('rf_app');

  it('les tables en ajout seul n\'acceptent l\'insertion que par colonnes, sans id ni date (pas d\'antidatage)', () => {
    expect(APPEND_ONLY_SERVER_COLUMNS).toEqual(expect.arrayContaining(['id', 'at']));
    expect(sql).toContain('REVOKE INSERT ON public.%I FROM %I');
    expect(sql).toContain("GRANT INSERT (%s) ON public.%I TO %I");
    expect(sql).toContain("a.attname <> ALL (ARRAY['id', 'at', 'created_at', 'ran_at'])");
  });

  it('EXECUTE des fonctions SECURITY DEFINER retire a PUBLIC et accorde au role applicatif', () => {
    expect(DEFINER_FUNCTIONS).toEqual(['rf_purge_audit_log', 'rf_sync_cursor_hold_age', 'rf_sync_record_visible', 'rf_sync_revoked_farm_ids', 'rf_purge_parcours_farm', 'rf_erase_parcours_farm']);
    expect(sql).toContain('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION %s TO %I');
  });
});

describe('historique de portee en lecture seule pour le role applicatif (m-7)', () => {
  const sql = appRoleGrantsSql('rf_app');

  it('membership_scope_history : SELECT seulement (ni INSERT par colonnes, ni UPDATE, ni DELETE), meme marquee rf:append-only', () => {
    expect(READ_ONLY_TABLES).toEqual(expect.arrayContaining(['typeorm_migrations', 'membership_scope_history']));
    expect(APPEND_ONLY_TABLES).not.toContain('membership_scope_history');
    expect(READ_ONLY_TABLES).toContain('scope_history_retention_proofs');
    expect(sql).toContain("c.relname <> ALL (ARRAY['typeorm_migrations', 'membership_scope_history', 'scope_history_retention_proofs'])");
    expect(sql).toContain("AND c.relname = ANY (ARRAY['typeorm_migrations', 'membership_scope_history', 'scope_history_retention_proofs'])");
    expect(sql).toContain('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.%I FROM %I');
    // The append-only loop (which grants INSERT by columns) skips the read-only tables, and runs before the read-only loop.
    expect(sql.indexOf('c.relname <> ALL')).toBeLessThan(sql.indexOf('GRANT INSERT (%s)'));
    expect(sql.indexOf('GRANT INSERT (%s)')).toBeLessThan(sql.indexOf('REVOKE INSERT, UPDATE, DELETE, TRUNCATE'));
  });

  it('les deux fonctions du pull sont accordees nommement ; la purge de l historique et le calcul de visibilite ne le sont pas (revue v8 MAJ-1)', () => {
    expect(sql).toContain("'rf_sync_record_visible', 'rf_sync_revoked_farm_ids'");
    expect(DEFINER_FUNCTIONS).not.toContain('rf_purge_membership_scope_history');
    expect(DEFINER_FUNCTIONS).not.toContain('rf_scope_visible_farms');
    expect(DEFINER_FUNCTIONS).not.toContain('rf_scope_history_purgeable');
  });

  it('assertLeastPrivilegeRole refuse un role qui peut ecrire dans une table en lecture seule (revue v8 MIN-5)', async () => {
    await expect(assertLeastPrivilegeRole(dsReturning({ ...ROLE_OK, writable_read_only: 'membership_scope_history' }), {})).rejects.toThrow(
      /ecrire dans une table en lecture seule \(membership_scope_history\)/,
    );
    await expect(assertLeastPrivilegeRole(dsReturning({ ...ROLE_OK, writable_read_only: null }), {})).resolves.toBeUndefined();
  });
});

describe('privilegedWindow (derogation bornee)', () => {
  const now = new Date('2026-12-01T10:00:00Z');
  it('refuse sans drapeau, sans date, avec une date invalide, expiree ou trop lointaine', () => {
    expect(privilegedWindow({}, now)).toMatchObject({ ok: false });
    expect(privilegedWindow({ ALLOW_PRIVILEGED_DB_ROLE: '1' }, now)).toMatchObject({ ok: false, reason: expect.stringContaining('UNTIL') });
    expect(privilegedWindow({ ALLOW_PRIVILEGED_DB_ROLE: '1', ALLOW_PRIVILEGED_DB_ROLE_UNTIL: 'demain' }, now)).toMatchObject({ ok: false });
    expect(privilegedWindow({ ALLOW_PRIVILEGED_DB_ROLE: '1', ALLOW_PRIVILEGED_DB_ROLE_UNTIL: '2026-11-30' }, now)).toMatchObject({ ok: false, reason: expect.stringContaining('expire') });
    expect(privilegedWindow({ ALLOW_PRIVILEGED_DB_ROLE: '1', ALLOW_PRIVILEGED_DB_ROLE_UNTIL: '2027-03-01' }, now)).toMatchObject({ ok: false, reason: expect.stringContaining('30 jours') });
  });
  it('accepte jusqu\'a 30 jours, date du jour comprise', () => {
    expect(privilegedWindow({ ALLOW_PRIVILEGED_DB_ROLE: '1', ALLOW_PRIVILEGED_DB_ROLE_UNTIL: '2026-12-01' }, now)).toEqual({ ok: true, daysLeft: 0 });
    expect(privilegedWindow({ ALLOW_PRIVILEGED_DB_ROLE: '1', ALLOW_PRIVILEGED_DB_ROLE_UNTIL: '2026-12-31' }, now)).toEqual({ ok: true, daysLeft: 30 });
  });
});

describe('assertLeastPrivilegeRole (demarrage en production)', () => {
  const NOW = new Date('2026-12-01T10:00:00Z');
  it('accepte le role applicatif', async () => {
    await expect(assertLeastPrivilegeRole(dsReturning(ROLE_OK), {}, NOW)).resolves.toBeUndefined();
  });

  it('refuse un superutilisateur, un BYPASSRLS, un CREATEROLE, un proprietaire de tables, sequences ou fonctions', async () => {
    await expect(assertLeastPrivilegeRole(dsReturning({ ...ROLE_OK, who: 'recallfarm', rolsuper: true }), {}, NOW)).rejects.toThrow(/superutilisateur/);
    await expect(assertLeastPrivilegeRole(dsReturning({ ...ROLE_OK, rolbypassrls: true }), {}, NOW)).rejects.toThrow(/BYPASSRLS/);
    await expect(assertLeastPrivilegeRole(dsReturning({ ...ROLE_OK, rolcreaterole: true }), {}, NOW)).rejects.toThrow(/CREATEROLE/);
    await expect(assertLeastPrivilegeRole(dsReturning({ ...ROLE_OK, owned_objects: 41 }), {}, NOW)).rejects.toThrow(/proprietaire de 41 table/);
    await expect(assertLeastPrivilegeRole(dsReturning({ ...ROLE_OK, owned_functions: 2 }), {}, NOW)).rejects.toThrow(/proprietaire de 2 fonction/);
  });

  it('refuse un role MEMBRE d\'un role proprietaire (heritage ou SET ROLE)', async () => {
    await expect(assertLeastPrivilegeRole(dsReturning({ ...ROLE_OK, member_of_owners: 'rf_owner' }), {}, NOW)).rejects.toThrow(/membre d'un role proprietaire \(rf_owner\)/);
  });

  it('la derogation est bornee : sans date, expiree ou trop lointaine elle est refusee ; valide, elle journalise une ERREUR', async () => {
    const priv = dsReturning({ ...ROLE_OK, rolsuper: true });
    await expect(assertLeastPrivilegeRole(priv, { ALLOW_PRIVILEGED_DB_ROLE: '1' }, NOW)).rejects.toThrow(/derogation refusee/);
    await expect(assertLeastPrivilegeRole(priv, { ALLOW_PRIVILEGED_DB_ROLE: '1', ALLOW_PRIVILEGED_DB_ROLE_UNTIL: '2026-11-01' }, NOW)).rejects.toThrow(/expire/);
    await expect(assertLeastPrivilegeRole(priv, { ALLOW_PRIVILEGED_DB_ROLE: '1', ALLOW_PRIVILEGED_DB_ROLE_UNTIL: '2027-06-01' }, NOW)).rejects.toThrow(/30 jours/);
    const err = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(assertLeastPrivilegeRole(priv, { ALLOW_PRIVILEGED_DB_ROLE: '1', ALLOW_PRIVILEGED_DB_ROLE_UNTIL: '2026-12-15' }, NOW)).resolves.toBeUndefined();
    expect(err).toHaveBeenCalledWith(expect.stringContaining('14 jour(s) restant(s)'));
    err.mockRestore();
  });
});
