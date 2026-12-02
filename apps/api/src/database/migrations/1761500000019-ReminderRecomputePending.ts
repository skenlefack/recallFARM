import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Recalcul en attente par sujet (Q-PAR-WF-08 (3), RG-SYN-01, reserves R3 et R4 de l'architecte) : un sujet dont le recalcul des rappels a
 * echoue de facon inattendue pendant la synchro de son acte (acte applique) attend ici ; RemindersService.retryPendingRecomputes le reprend
 * (planificateur toutes les 10 min et au demarrage). Distinct du `recompute_pending` par version de pack (param_publications, ADR-007).
 * Table technique du serveur : jamais synchronisee ni exposee, donc sans champs de synchro. Ids et type d'erreur seulement, aucune donnee
 * personnelle. `next_attempt_at` : repli exponentiel plafonne a 24 h (un sujet qui echoue toujours ne bloque pas les suivants) ;
 * `marked_at` : instant de la derniere ecriture du marqueur (clock_timestamp, a chaque upsert) : un recalcul qui reussit n'efface que
 * la version du marqueur (`marked_at`) qu'il a lue avant les actes, ou ecrite lui-meme (revue v9 M1, sans horloge). `abandoned_at` : pose apres RECOMPUTE_MAX_RETRIES essais, la ligne est gardee et visible (jauge et alerte).
 * Additive. Plan de retour (down) : supprime la table ; les marqueurs sont perdus, le prochain acte du sujet recalcule (runbook : lancer la
 * reprise avant un down). Les droits du role applicatif viennent de la boucle de droits (app-role.ts).
 */
export class ReminderRecomputePending1761500000019 implements MigrationInterface {
  name = 'ReminderRecomputePending1761500000019';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE reminder_recompute_pending (
      subject_type text NOT NULL CHECK (subject_type IN ('batch', 'dog', 'animal')),
      subject_id uuid NOT NULL,
      farm_id uuid,
      since timestamptz NOT NULL DEFAULT now(),
      attempts int NOT NULL DEFAULT 1,
      last_error text,
      marked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      next_attempt_at timestamptz NOT NULL DEFAULT now(),
      abandoned_at timestamptz,
      PRIMARY KEY (subject_type, subject_id)
    )`);
    await q.query(`CREATE INDEX reminder_recompute_pending_next_idx ON reminder_recompute_pending (next_attempt_at) WHERE abandoned_at IS NULL`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS reminder_recompute_pending`);
  }
}
