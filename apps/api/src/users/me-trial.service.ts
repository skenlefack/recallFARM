import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Entitlements, EntitlementsService } from '../billing/entitlements.service';
import { TrialService } from '../billing/trial.service';
import { KvService } from '../common/kv.service';
import { ME_TRIAL_WINDOW_MS, meTrialRateKey, meTrialRateLimit, meTrialStatus, trialUnavailable } from './me-trial';

/**
 * BE-09 : POST /v1/me/trial. Le compte connecte demarre son essai d'un geste : `startTrial(user, 'me_trial', manager)` dans une transaction
 * (eligibilite, verrou du compte, empreintes des seuls identifiants prouves : TrialService, BB-01), puis droits relus et jeton v2 neuf.
 * Chaque appel compte dans la limite, avant toute lecture (un 200 idempotent aussi). Un poivre absent ou invalide fait lever startTrial :
 * l'erreur est journalisee et rendue 500 par le filtre global, jamais 422.
 */
@Injectable()
export class MeTrialService {
  private readonly logger = new Logger('MeTrial');

  constructor(
    private readonly ds: DataSource,
    private readonly trials: TrialService,
    private readonly entitlements: EntitlementsService,
    private readonly kv: KvService,
  ) {}

  async start(userId: string, now = new Date()): Promise<{ status: 200 | 201; view: Entitlements }> {
    const limited = meTrialRateLimit(await this.kv.hit(meTrialRateKey(userId), ME_TRIAL_WINDOW_MS));
    if (limited) throw limited;
    // Jeton valide d'un compte supprime (ou efface) : compte_inconnu, comme startTrial pour une ligne absente.
    const rows: Array<{ country: string }> = await this.ds.query(`SELECT country FROM users WHERE id = $1 AND deleted_at IS NULL`, [userId]);
    if (!rows[0]) throw trialUnavailable('compte_inconnu');
    let result;
    try {
      result = await this.ds.transaction((m) => this.trials.startTrial({ id: userId, country: rows[0].country }, 'me_trial', m, now));
    } catch (e) {
      this.logger.error(`POST /v1/me/trial du compte ${userId} en echec (erreur d'exploitation, rendue 500) : ${(e as Error).message}`);
      throw e;
    }
    const status = meTrialStatus(result);
    // Apres le COMMIT : les droits relus sont ceux de l'essai (lecture seule levee), le jeton v2 est signe de nouveau.
    this.entitlements.invalidate('user', userId);
    return { status, view: await this.entitlements.forUser(userId) };
  }
}
