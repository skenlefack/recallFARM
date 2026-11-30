/** Role applicatif a privileges minimaux (revue v7-audit M-A2) : jeu de droits genere et garde de demarrage. */
import type { DataSource } from 'typeorm';
import { APPEND_ONLY_MARKER, APPEND_ONLY_TABLES, appRoleGrantsSql, assertLeastPrivilegeRole, assertRoleName } from './app-role';

const dsReturning = (row: Record<string, unknown>) => ({ query: async () => [row] }) as unknown as DataSource;
const ROLE_OK = { who: 'rf_app', rolsuper: false, rolbypassrls: false, rolcreaterole: false, owned_tables: 0 };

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

describe('assertLeastPrivilegeRole (demarrage en production)', () => {
  it('accepte le role applicatif', async () => {
    await expect(assertLeastPrivilegeRole(dsReturning(ROLE_OK), {})).resolves.toBeUndefined();
  });

  it('refuse un superutilisateur, un BYPASSRLS, un CREATEROLE ou un proprietaire de tables', async () => {
    await expect(assertLeastPrivilegeRole(dsReturning({ ...ROLE_OK, who: 'recallfarm', rolsuper: true }), {})).rejects.toThrow(/superutilisateur/);
    await expect(assertLeastPrivilegeRole(dsReturning({ ...ROLE_OK, rolbypassrls: true }), {})).rejects.toThrow(/BYPASSRLS/);
    await expect(assertLeastPrivilegeRole(dsReturning({ ...ROLE_OK, rolcreaterole: true }), {})).rejects.toThrow(/CREATEROLE/);
    await expect(assertLeastPrivilegeRole(dsReturning({ ...ROLE_OK, owned_tables: 41 }), {})).rejects.toThrow(/proprietaire de 41 table/);
  });

  it('ALLOW_PRIVILEGED_DB_ROLE=1 tolere (periode de migration) avec un avertissement', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(assertLeastPrivilegeRole(dsReturning({ ...ROLE_OK, rolsuper: true }), { ALLOW_PRIVILEGED_DB_ROLE: '1' })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('ALLOW_PRIVILEGED_DB_ROLE=1'));
    warn.mockRestore();
  });
});
