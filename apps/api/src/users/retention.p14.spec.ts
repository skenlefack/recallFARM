import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, sep } from 'path';
import {
  ACCOUNT_NOTICE_ANON_SQL,
  ACCOUNT_NOTICE_TEMPLATES,
  EMAIL_LOG_ANON_SQL,
  EMAIL_LOG_RETENTION_DAYS,
  PURGE_NOTICE_ANON_SQL,
  PURGE_NOTICE_EMAIL_RETENTION_MONTHS,
  PURGE_NOTICE_EMAIL_TEMPLATE,
  RetentionService,
  TRIAL_GRANT_RETENTION_MONTHS,
  TRIAL_GRANTS_PURGE_SQL,
} from './retention.service';

/**
 * BE-12 (conservation P1.4) : (a) e-mails journalises a 90 jours, avis de preavis a 12 mois (Q-ESSAI-22, Q-V3-02) ; (b) empreintes d'essai des
 * comptes supprimes a 24 mois (Q-ESSAI-10) ; (d) aucun code n'ecrit `outbound_emails` (D-14 : le journal des e-mails est outbound_messages).
 * Les durees sur base reelle (J+89 / J+91, 11 / 13 mois, 23 / 25 mois) et les plans d'execution : test/retention-p14.e2e-spec.ts.
 */
const flat = (q: string) => q.replace(/\s+/g, ' ').trim();

describe('durees (decisions ecrites)', () => {
  it('90 jours, 12 mois pour purge_notice_email, 24 mois pour trial_grants', () => {
    expect([EMAIL_LOG_RETENTION_DAYS, PURGE_NOTICE_EMAIL_TEMPLATE, PURGE_NOTICE_EMAIL_RETENTION_MONTHS, TRIAL_GRANT_RETENTION_MONTHS]).toEqual([90, 'purge_notice_email', 12, 24]);
  });
});

describe('requetes : filtre EXACT de l index partiel outbound_email_retention_idx (revue A-02)', () => {
  it.each([EMAIL_LOG_ANON_SQL, ACCOUNT_NOTICE_ANON_SQL, PURGE_NOTICE_ANON_SQL])('%#', (q) => {
    expect(flat(q)).toContain(`WHERE channel = 'email' AND recipient_user_id IS NOT NULL AND queued_at < now() - make_interval(`);
    expect(q).not.toMatch(/DELETE/);
  });

  it.each([EMAIL_LOG_ANON_SQL, PURGE_NOTICE_ANON_SQL])('lien au compte efface (%#)', (q) => {
    expect(flat(q)).toContain(`WHERE channel = 'email' AND recipient_user_id IS NOT NULL AND queued_at < now() - make_interval(`);
    // Lien au compte, numero eventuel et corps effaces ; la ligne reste (statut, cout).
    expect(flat(q)).toContain(`SET recipient_phone = CASE WHEN recipient_phone IS NULL THEN NULL ELSE '***' END, body = NULL, recipient_user_id = NULL`);
    expect(q).not.toMatch(/DELETE/);
  });

  it('90 jours pour tout gabarit sauf l avis de preavis ; 12 mois pour l avis', () => {
    expect(flat(EMAIL_LOG_ANON_SQL)).toContain('make_interval(days => $1) AND template_code <> ALL($2::text[])');
    expect(flat(PURGE_NOTICE_ANON_SQL)).toContain('make_interval(months => $1) AND template_code = $2');
  });

  it('MAJ-3 : avis de compte (trial_notice, read_only_notice) : numero et corps effaces, lien au compte GARDE (idempotence des avis), rien de retraite', () => {
    expect([...ACCOUNT_NOTICE_TEMPLATES]).toEqual(['trial_notice', 'read_only_notice']);
    const q = flat(ACCOUNT_NOTICE_ANON_SQL);
    expect(q).toContain(`SET recipient_phone = CASE WHEN recipient_phone IS NULL THEN NULL ELSE '***' END, body = NULL WHERE`);
    expect(q).not.toMatch(/recipient_user_id = NULL/);
    expect(q).toContain('template_code = ANY($2::text[])');
    expect(q).toContain(`AND (body IS NOT NULL OR recipient_phone <> '***')`);
  });

  it('trial_grants : seulement les comptes supprimes (index partiel users_deleted_at_idx)', () => {
    expect(flat(TRIAL_GRANTS_PURGE_SQL)).toBe(
      'DELETE FROM trial_grants WHERE user_id IN (SELECT id FROM users WHERE deleted_at IS NOT NULL AND deleted_at < now() - make_interval(months => $1))',
    );
  });
});

describe('RetentionService : passes de BE-12', () => {
  const make = () => {
    const calls: Array<[string, unknown[] | undefined]> = [];
    const ds = { query: jest.fn(async (q: string, p?: unknown[]) => (calls.push([q, p]), [[], 3])) };
    return { svc: new RetentionService(ds as never, null as never), calls };
  };

  it('anonymizeEmailLogs : trois requetes avec leurs durees, total des lignes', async () => {
    const t = make();
    expect(await t.svc.anonymizeEmailLogs()).toBe(9);
    expect(t.calls).toEqual([
      [EMAIL_LOG_ANON_SQL, [90, ['purge_notice_email', 'trial_notice', 'read_only_notice']]],
      [ACCOUNT_NOTICE_ANON_SQL, [90, ['trial_notice', 'read_only_notice']]],
      [PURGE_NOTICE_ANON_SQL, [12, 'purge_notice_email']],
    ]);
  });

  it('purgeTrialGrants : 24 mois', async () => {
    const t = make();
    expect(await t.svc.purgeTrialGrants()).toBe(3);
    expect(t.calls).toEqual([[TRIAL_GRANTS_PURGE_SQL, [24]]]);
  });

  it('la passe nocturne les lance', async () => {
    const svc = new RetentionService({} as never, null as never);
    const order: string[] = [];
    for (const m of ['purgeExpiredDeletions', 'purgeExports', 'anonymizeOldLogs', 'anonymizeEmailLogs', 'purgeTrialGrants', 'purgeOtpCodes', 'purgeLinkTokens', 'purgeSignupRequests', 'purgeLeads', 'purgeAnalyticsEvents', 'purgeAuditLog'] as const) {
      jest.spyOn(svc, m).mockImplementation(async () => (order.push(m), 0));
    }
    await svc.run();
    expect(order).toEqual(expect.arrayContaining(['anonymizeEmailLogs', 'purgeTrialGrants']));
    expect(order).toHaveLength(11);
  });
});

describe('(d) aucun code n ecrit outbound_emails (D-14)', () => {
  const src = join(__dirname, '..');
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') && !p.endsWith('.spec.ts') ? [p] : [];
    });
  const WRITE = /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+outbound_emails\b|getRepository\(\s*OutboundEmail\s*\)|\bOutboundEmail\b[^;\n]*\.(save|insert|update|delete)\(/;

  it('le motif reconnait une ecriture et laisse une lecture', () => {
    for (const w of ['INSERT INTO outbound_emails (id) VALUES ($1)', 'UPDATE outbound_emails SET status = $1', 'DELETE FROM outbound_emails WHERE id = $1', 'ds.getRepository(OutboundEmail)']) expect(w).toMatch(WRITE);
    for (const r of ['SELECT status FROM outbound_emails', "@Entity('outbound_emails')"]) expect(r).not.toMatch(WRITE);
  });

  it('hors du module database (entite, migrations), aucun fichier n ecrit la table', () => {
    const files = walk(src);
    expect(files.length).toBeGreaterThan(100);
    const writers = files.filter((p) => !relative(src, p).split(sep).join('/').startsWith('database/')).filter((p) => WRITE.test(readFileSync(p, 'utf8')));
    expect(writers.map((p) => relative(src, p).split(sep).join('/'))).toEqual([]);
  });
});
