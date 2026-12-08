import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { config } from '../../config';
import { READ_ONLY_COVERAGE, uncoveredChannels } from './read-only.coverage';
import { AppError } from '../../common/errors';
import type { ReadOnlyReason } from '../../params/engine/entitlements';
import { EntitlementsService, FarmRights, WriteScopeTarget } from '../entitlements.service';

/** Action of an ordinary write; any other value is an action of `entitlement_policy.read_only_allowed_actions` (e.g. `rappel_fait`). */
export const ORDINARY_WRITE = 'ecriture';

export interface ReadOnlyDecision {
  allowed: boolean;
  /**
   * `non_appliquee`: TRIAL_ENFORCEMENT is off; `droits`: the rights allow it; `action`: read-only but the action is permitted by the policy;
   * `fenetre_rejeu`: read-only, replay inside the window; `refuse`: not permitted.
   */
  via: 'non_appliquee' | 'droits' | 'action' | 'fenetre_rejeu' | 'refuse';
  scope: 'ferme' | 'organisation' | 'compte' | null;
  reason: ReadOnlyReason | null;
  read_only_since: string | null;
  required_plan: string | null;
}

const MESSAGES: Record<ReadOnlyReason, string> = {
  essai_termine: 'Votre essai est terminé : payez pour continuer à saisir. Vos données restent visibles.',
  abonnement_termine: 'Votre abonnement est terminé : payez pour continuer à saisir. Vos données restent visibles.',
  aucun_droit: 'Aucune formule active : payez pour continuer à saisir. Vos données restent visibles.',
};

/**
 * Read-only rule for the services that have no HTTP user behind them or that decide per change (USSD, incoming SMS, `/sync/push`) and for the global guard
 * (ADR-018, D-11 points 4 and 6, contract x-read-only-policy). The rights are those of the TARGET: the farm (owner and organisation), else the
 * organisation, else the account; never the actor alone. With TRIAL_ENFORCEMENT=off nothing is blocked and nothing is read.
 */
@Injectable()
export class ReadOnlyPolicy implements OnModuleInit {
  private readonly logger = new Logger('ReadOnly');

  constructor(private readonly entitlements: EntitlementsService) {}

  /** `TRIAL_ENFORCEMENT=on` is refused while a channel that writes without the guard is not wired to this policy (read-only.coverage.ts). */
  onModuleInit(): void {
    ReadOnlyPolicy.assertCovered(this.enforced && !config().openapiExport);
  }

  static assertCovered(enforced: boolean, coverage: Readonly<Record<string, boolean>> = READ_ONLY_COVERAGE): void {
    const missing = uncoveredChannels(coverage);
    if (enforced && missing.length) {
      throw new Error(`TRIAL_ENFORCEMENT=on refuse : ${missing.join(', ')} ecrivent sans passer par ReadOnlyPolicy (BE-03, BE-05) ; garder off tant que ces canaux ne sont pas branches`);
    }
  }

  get enforced(): boolean {
    return this.entitlements.enforced;
  }

  /**
   * Decision for a write. [opts.replay]: the request is a replay of a write made before the end of the rights (header `X-RF-Replay: 1`, or the sync push):
   * allowed when the SERVER time is before `read_only_since` + `sync_drain_hours`, never when `read_only_since` is unknown. [opts.now]: server clock.
   */
  async decide(target: WriteScopeTarget, action: string = ORDINARY_WRITE, opts: { replay?: boolean; now?: Date } = {}): Promise<ReadOnlyDecision> {
    if (!this.enforced) return { allowed: true, via: 'non_appliquee', scope: null, reason: null, read_only_since: null, required_plan: null };
    const now = opts.now ?? new Date();
    const v = await this.entitlements.writeVerdict(target, action, now);
    const st = v.state;
    const base = { scope: v.scope, reason: st.read_only_reason, read_only_since: st.read_only_since, required_plan: st.plan };
    if (v.allowed) return { ...base, allowed: true, via: st.read_only ? 'action' : 'droits' };
    const since = st.read_only_since === null ? null : Date.parse(st.read_only_since);
    if (opts.replay && since !== null && v.sync_drain_hours > 0 && now.getTime() < since + v.sync_drain_hours * 3_600_000) {
      // Journal (identifiers and counts only): how many writes pass through the window, to size sync_drain_hours (revue f-9).
      this.logger.log(`rejeu accepte dans la fenetre (portee ${v.scope}, lecture seule depuis ${st.read_only_since}, fenetre ${v.sync_drain_hours} h)`);
      return { ...base, allowed: true, via: 'fenetre_rejeu' };
    }
    return { ...base, allowed: false, via: 'refuse' };
  }

  /** 403 PLAN_REQUIRED, `details.rule = SUB-READ-ONLY` (contract ReadOnlyErrorView). */
  static error(d: ReadOnlyDecision): AppError {
    const reason = d.reason ?? 'aucun_droit';
    return new AppError('PLAN_REQUIRED', MESSAGES[reason], {
      details: { rule: 'SUB-READ-ONLY', reason, read_only_since: d.read_only_since, scope: d.scope, ...(d.required_plan ? { required_plan: d.required_plan } : {}) },
    });
  }

  /** Throws the read-only error when the write on [target] is not permitted. */
  async assertTarget(target: WriteScopeTarget, action: string = ORDINARY_WRITE, opts: { replay?: boolean; now?: Date } = {}): Promise<ReadOnlyDecision> {
    const d = await this.decide(target, action, opts);
    if (!d.allowed) throw ReadOnlyPolicy.error(d);
    return d;
  }

  /** For the services: `await policy.assertWritable(farm, 'ecriture')` or `(farm, 'rappel_fait')` (USSD, incoming SMS, health events). */
  assertWritable(farm: FarmRights & { id: string }, action: string = ORDINARY_WRITE, opts: { replay?: boolean; now?: Date } = {}): Promise<ReadOnlyDecision> {
    return this.assertTarget({ farm }, action, opts);
  }
}
