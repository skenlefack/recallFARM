import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Montants : an amount is always stored with its currency (ISO 4217), never completed by a default.
 * health_events.cost_minor and stock_movements.unit_cost_minor have a nullable currency (no cost, no
 * currency): the CHECK makes "amount without currency" impossible, so money() never meets one.
 *
 * Existing rows are never changed by the migration (the currency of an old amount is a business fact):
 * up stops with the rows to fix first (runbook: apps/api/README.md, « Montants sans devise »).
 * Reversible: down drops only the constraints.
 */
const CHECKS = [
  { table: 'health_events', amount: 'cost_minor', name: 'health_events_cost_currency_ck' },
  { table: 'stock_movements', amount: 'unit_cost_minor', name: 'stock_movements_unit_cost_currency_ck' },
];

export class MoneyCurrencyCheck1761500000007 implements MigrationInterface {
  name = 'MoneyCurrencyCheck1761500000007';

  public async up(q: QueryRunner): Promise<void> {
    const bad: string[] = [];
    for (const c of CHECKS) {
      await q.query(`LOCK TABLE ${c.table} IN SHARE ROW EXCLUSIVE MODE`);
      const rows: Array<{ id: string }> = await q.query(`SELECT id::text AS id FROM ${c.table} WHERE ${c.amount} IS NOT NULL AND currency IS NULL ORDER BY id`);
      if (rows.length) bad.push(`${c.table} : ${rows.map((r) => r.id).join(', ')}`);
    }
    if (bad.length) {
      throw new Error(`MoneyCurrencyCheck : montants enregistres sans devise. Renseigner la devise de l'exploitation sur ces lignes avant de relancer la migration : ${bad.join(' ; ')}`);
    }
    for (const c of CHECKS) await q.query(`ALTER TABLE ${c.table} ADD CONSTRAINT ${c.name} CHECK (${c.amount} IS NULL OR currency IS NOT NULL)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    for (const c of CHECKS) await q.query(`ALTER TABLE ${c.table} DROP CONSTRAINT IF EXISTS ${c.name}`);
  }
}
