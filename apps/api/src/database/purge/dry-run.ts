import { rowsOf, Transactor } from './db';
import { PURGE_CRITERIA } from './criteria';
import { evaluateAccounts, noticeNotDelivered, PurgeContext, recheckAccount, retiredPlanCodes, syncedUserIds } from './evaluate';

export interface DryRunOptions {
  goLiveAt: Date;
  cutoverAt: Date | null;
  now?: Date;
  /** Plan codes retired from the packs; read from the published pack versions when absent. */
  retiredPlans?: readonly string[];
}

export interface DryRunReport {
  mode: 'dry-run';
  criteria_version: string;
  generated_at: string;
  go_live_at: string;
  cutover_at: string | null;
  retired_plans: string[];
  /** Accounts that pass I-CREATED and I-ALIVE (I-FREE is reported as X-SUB-PRICE / X-SUB-PLAN: the two are equivalent). */
  total_candidats: number;
  /** Candidates excluded, by reason: the FIRST reason that applies, in the order of the specification (the sum with perimetre_final is total_candidats). */
  par_motif_exclusion: Record<string, number>;
  /** Same counts, every reason that applies (an account can count in several). */
  par_motif_cumule: Record<string, number>;
  /** Accounts the pass would notify and, after the notice, erase: still in the perimeter after the per-account re-read. */
  perimetre_final: number;
  synchronises_30_jours: number;
  connectes_30_jours: number;
  avec_fermes: number;
  avec_rappels_ouverts: number;
  preavis: {
    /** Channels the notice could use for the accounts of the final perimeter (rule of notice.channels_rule); the app message is always possible. */
    par_canal: { sms: number; email: number; sms_et_email: number; application_seule: number; email_sans_date_du_preavis: number };
    /** Accounts whose item (run in notice) has no delivered notice yet: never erased. Zero until a run exists (BB-04 b, wave 4). */
    preavis_non_remis: number;
  };
  /** Per-account re-read under `users FOR UPDATE` + `checkout:<account>`: what became of the accounts of the first pass. */
  relecture: { confirmes: number; exclus: number; reportes: number; hors_perimetre: number };
  /** Rows written by this command: always zero in a dry run. */
  ecritures: 0;
}

const zeros = (): Record<string, number> => Object.fromEntries(PURGE_CRITERIA.exclusions.map((x) => [x.reason, 0]));

/**
 * Phase 1 of `accounts:purge-decouverte` (dry run): counts and report, NOTHING written (no run, no item, no audit row, no user). The per-account
 * re-read takes row and advisory locks for the length of its transaction only. Accounts are read by keyset on `users.id`, in batches.
 */
export async function dryRun(db: Transactor, opts: DryRunOptions): Promise<DryRunReport> {
  if (!(opts.goLiveAt instanceof Date) || Number.isNaN(opts.goLiveAt.getTime())) throw new Error('goLiveAt invalide');
  const now = opts.now ?? new Date();
  const retiredPlans = opts.retiredPlans ? [...opts.retiredPlans] : await retiredPlanCodes(db);
  const ctx: PurgeContext = { goLiveAt: opts.goLiveAt, cutoverAt: opts.cutoverAt, retiredPlans, now };
  const synced = await syncedUserIds(db, now);

  const report: DryRunReport = {
    mode: 'dry-run',
    criteria_version: PURGE_CRITERIA.version,
    generated_at: now.toISOString(),
    go_live_at: opts.goLiveAt.toISOString(),
    cutover_at: opts.cutoverAt ? opts.cutoverAt.toISOString() : null,
    retired_plans: [...retiredPlans],
    total_candidats: 0,
    par_motif_exclusion: zeros(),
    par_motif_cumule: zeros(),
    perimetre_final: 0,
    synchronises_30_jours: 0,
    connectes_30_jours: 0,
    avec_fermes: 0,
    avec_rappels_ouverts: 0,
    preavis: { par_canal: { sms: 0, email: 0, sms_et_email: 0, application_seule: 0, email_sans_date_du_preavis: 0 }, preavis_non_remis: 0 },
    relecture: { confirmes: 0, exclus: 0, reportes: 0, hors_perimetre: 0 },
    ecritures: 0,
  };
  const reasonOf = new Map<string, string>(PURGE_CRITERIA.exclusions.map((x) => [x.id, x.reason]));

  let last = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const ids = rowsOf<{ id: string }>(
      await db.query(
        `SELECT id FROM users WHERE id > $1::uuid AND created_at < $2::timestamptz AND deleted_at IS NULL AND account_status <> 'cloture' ORDER BY id LIMIT ${PURGE_CRITERIA.batchSize}`,
        [last, opts.goLiveAt],
      ),
    ).map((r) => r.id);
    if (!ids.length) break;
    last = ids[ids.length - 1];

    const batch = await evaluateAccounts(db, ids, ctx);
    const inPerimeter: string[] = [];
    for (const a of batch) {
      report.total_candidats += 1;
      for (const f of a.flags) report.par_motif_cumule[reasonOf.get(f) as string] += 1;
      if (a.reason) report.par_motif_exclusion[a.reason] += 1;
      else if (a.inScopeBase) inPerimeter.push(a.id);
    }

    // Re-read of the first pass, account by account, under the locks of the erasure: the final perimeter is what survives it.
    const undelivered = await noticeNotDelivered(db, inPerimeter);
    for (const id of inPerimeter) {
      const r = await recheckAccount(db, id, ctx);
      if (r.status === 'reporte') report.relecture.reportes += 1;
      else if (r.status === 'hors_perimetre') report.relecture.hors_perimetre += 1;
      else if (r.status === 'exclu') report.relecture.exclus += 1;
      else if (r.account) {
        const a = r.account;
        report.relecture.confirmes += 1;
        report.perimetre_final += 1;
        if (synced.has(id)) report.synchronises_30_jours += 1;
        if (a.connected) report.connectes_30_jours += 1;
        if (a.hasFarms) report.avec_fermes += 1;
        if (a.hasOpenReminders) report.avec_rappels_ouverts += 1;
        const c = report.preavis.par_canal;
        if (a.smsEligible) c.sms += 1;
        if (a.emailEligible) c.email += 1;
        if (a.emailEligible && !a.emailDatesNotice) c.email_sans_date_du_preavis += 1;
        if (a.smsEligible && a.emailEligible) c.sms_et_email += 1;
        if (!a.smsEligible && !a.emailEligible) c.application_seule += 1;
        if (undelivered.has(id)) report.preavis.preavis_non_remis += 1;
      }
    }
  }
  return report;
}

/** Human summary (French), counts only: no identifier, number, address or name. */
export function describeReport(r: DryRunReport): string {
  const lines = [
    `Purge des comptes Decouverte, essai a blanc (criteres ${r.criteria_version}) : RIEN n'a ete ecrit.`,
    `Candidats (crees avant ${r.go_live_at}, vivants) : ${r.total_candidats}`,
    'Exclus, par motif (premier motif applicable) :',
    ...Object.entries(r.par_motif_exclusion).map(([k, v]) => `  - ${k} : ${v}`),
    `Perimetre final apres relecture compte par compte : ${r.perimetre_final}`,
    `  synchronises dans les 30 jours : ${r.synchronises_30_jours} ; connectes dans les 30 jours : ${r.connectes_30_jours}`,
    `  avec ferme(s) : ${r.avec_fermes} ; avec rappels ouverts : ${r.avec_rappels_ouverts}`,
    `Preavis possible par SMS : ${r.preavis.par_canal.sms} ; par e-mail : ${r.preavis.par_canal.email} ; les deux : ${r.preavis.par_canal.sms_et_email} ; e-mail qui ne date pas le preavis (adresse non verifiee) : ${r.preavis.par_canal.email_sans_date_du_preavis} ; application seule : ${r.preavis.par_canal.application_seule}`,
    `Preavis non remis : ${r.preavis.preavis_non_remis}`,
    `Relecture : ${r.relecture.confirmes} confirmes, ${r.relecture.exclus} exclus, ${r.relecture.reportes} reportes (verrou occupe), ${r.relecture.hors_perimetre} hors perimetre`,
  ];
  return lines.join('\n');
}
