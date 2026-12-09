import { readFileSync } from 'fs';
import { join } from 'path';
import { PURGE_ITEM_REASONS } from '../migrations/1761500000027-SignupTrialTables';
import { PURGE_CRITERIA } from './criteria';
import { EVALUATION_SQL } from './evaluate';

/** DI-02: the criteria the code applies are those of the specification file (docs/contracts/purge-decouverte.criteria.json). */
const FILE = join(__dirname, '../../../../../docs/contracts/purge-decouverte.criteria.json');
const spec = JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, any>;

describe('criteres du code = fichier de specification', () => {
  it('version, commande et mode par defaut', () => {
    expect(PURGE_CRITERIA.version).toBe(spec.version);
    expect(PURGE_CRITERIA.command).toBe(spec.command);
    expect(PURGE_CRITERIA.defaultMode).toBe(spec.defaults.mode);
    expect(PURGE_CRITERIA.executeRequires).toEqual(spec.execute_requires);
  });

  it('inclusions : memes identifiants, dans le meme ordre', () => {
    expect(PURGE_CRITERIA.inclusions).toEqual(spec.scope_inclusion.map((x: { id: string }) => x.id));
  });

  it('exclusions : memes identifiants, memes motifs, meme ordre (le premier motif applicable est celui de l item)', () => {
    expect(PURGE_CRITERIA.exclusions.map((x) => ({ id: x.id, reason: x.reason }))).toEqual(
      spec.exclusions.map((x: { id: string; reason: string }) => ({ id: x.id, reason: x.reason })),
    );
  });

  it('les motifs sont ceux de la liste fermee du CHECK de la migration 027', () => {
    expect([...PURGE_CRITERIA.exclusions.map((x) => x.reason)].sort()).toEqual([...PURGE_ITEM_REASONS].sort());
  });

  it('echec definitif : 90 jours', () => {
    expect(spec.exclusions.find((x: { id: string }) => x.id === 'X-PAY-ANY').definitive_failure).toContain(`${PURGE_CRITERIA.definitiveFailureDays} jours`);
  });

  it('cles du rapport, preavis, lots, sauvegarde et audit', () => {
    expect(PURGE_CRITERIA.dryRunReport).toEqual(spec.dry_run_report);
    expect(PURGE_CRITERIA.noticeDaysBefore).toBe(spec.notice.days_before);
    expect(PURGE_CRITERIA.noticeChannels).toEqual(spec.notice.channels);
    expect(PURGE_CRITERIA.maxAccountsPerDay).toBe(spec.notice.waves.max_accounts_per_day);
    expect(PURGE_CRITERIA.batchSize).toBe(spec.per_account_transaction.batch_size);
    expect(PURGE_CRITERIA.itemStatuses).toEqual(spec.per_account_transaction.item_statuses);
    expect(PURGE_CRITERIA.backupMaxAgeHours).toBe(spec.backup.max_age_hours);
    expect(PURGE_CRITERIA.auditPersonalData).toBe(spec.audit.personal_data);
    expect(PURGE_CRITERIA.auditFields).toEqual(spec.audit.fields);
    expect(PURGE_CRITERIA.writesTrialFingerprints).toBe(spec.writes_trial_fingerprints);
  });

  it('la requete d evaluation lit une colonne par exclusion et ne contient aucune ecriture', () => {
    for (const x of PURGE_CRITERIA.exclusions) expect(EVALUATION_SQL).toContain(`AS ${x.id.toLowerCase().replace(/-/g, '_')}`);
    expect(EVALUATION_SQL).not.toMatch(/\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER)\b/i);
  });
});
