import { types } from 'pg';
import { DataSource, DataSourceOptions } from 'typeorm';
import { applyAppRoleGrants } from './app-role';
import { ENTITIES } from './entities';
import { InitSchema1761500000000 } from './migrations/1761500000000-InitSchema';
import { OptionalPostgis1761500000001 } from './migrations/1761500000001-OptionalPostgis';
import { PostgisLocation1761500000002 } from './migrations/1761500000002-PostgisLocation';
import { AnalyticsDaily1761500000003 } from './migrations/1761500000003-AnalyticsDaily';
import { config } from '../config';
import { Integrations1761500000004 } from './migrations/1761500000004-Integrations';
import { PaymentOpenGuard1761500000005 } from './migrations/1761500000005-PaymentOpenGuard';
import { SyncPushLocks1761500000006 } from './migrations/1761500000006-SyncPushLocks';
import { MoneyCurrencyCheck1761500000007 } from './migrations/1761500000007-MoneyCurrencyCheck';
// 1761500000008 and 009 are skipped on purpose (reserved during the parallel lots; TypeORM orders by timestamp,
// a later 008/009 would run after 010 on already migrated databases: give new migrations a number above 010).
import { RecomputeIndexes1761500000010 } from './migrations/1761500000010-RecomputeIndexes';
import { MetricsPartialIndexes1761500000011 } from './migrations/1761500000011-MetricsPartialIndexes';
// 012 is reserved (species branch): 013 keeps the order whichever lands first.
import { SyncCursorSafe1761500000013 } from './migrations/1761500000013-SyncCursorSafe';
import { ConsentsKeysetIndex1761500000014 } from './migrations/1761500000014-ConsentsKeysetIndex';
import { AuditLogAppendOnly1761500000015 } from './migrations/1761500000015-AuditLogAppendOnly';
import { DefinerFunctionsHardening1761500000017 } from './migrations/1761500000017-DefinerFunctionsHardening';
import { ConsentsSharedIndex1761500000016 } from './migrations/1761500000016-ConsentsSharedIndex';
import { MembershipScopeHistory1761500000018 } from './migrations/1761500000018-MembershipScopeHistory';
import { ReminderRecomputePending1761500000019 } from './migrations/1761500000019-ReminderRecomputePending';
import { PaymentAggregators1761500000021 } from './migrations/1761500000021-PaymentAggregators';
import { AdminNotifications1761500000022 } from './migrations/1761500000022-AdminNotifications';
import { PasswordAuth1761500000025 } from './migrations/1761500000025-PasswordAuth';
import { TrialAccountColumns1761500000026 } from './migrations/1761500000026-TrialAccountColumns';
import { SignupTrialTables1761500000027 } from './migrations/1761500000027-SignupTrialTables';
import { SignupPassword1761500000028 } from './migrations/1761500000028-SignupPassword';
import { OutboundMessagesEmailIndexes1761500000029 } from './migrations/1761500000029-OutboundMessagesEmailIndexes';
import { OutboundMessagesEmailRecipient1761500000030 } from './migrations/1761500000030-OutboundMessagesEmailRecipient';
import { PurgeNoticeChannels1761500000031 } from './migrations/1761500000031-PurgeNoticeChannels';
import { UsersAccountOrigin1761500000032 } from './migrations/1761500000032-UsersAccountOrigin';
import { RetentionIndexes1761500000033 } from './migrations/1761500000033-RetentionIndexes';
import { Parcours1761500000034 } from './migrations/1761500000034-Parcours';
import { ParcoursImpactContributors1761500000035 } from './migrations/1761500000035-ParcoursImpactContributors';
import { ParcoursImpactFreezes1761500000036 } from './migrations/1761500000036-ParcoursImpactFreezes';

// Keep business dates as 'YYYY-MM-DD' strings and return numerics/bigints as JS numbers.
types.setTypeParser(1082, (v: string) => v); // date
types.setTypeParser(20, (v: string) => Number(v)); // int8
types.setTypeParser(1700, (v: string) => Number(v)); // numeric

export const MIGRATIONS = [InitSchema1761500000000, OptionalPostgis1761500000001, PostgisLocation1761500000002, AnalyticsDaily1761500000003, Integrations1761500000004, PaymentOpenGuard1761500000005, SyncPushLocks1761500000006, MoneyCurrencyCheck1761500000007, RecomputeIndexes1761500000010, MetricsPartialIndexes1761500000011, SyncCursorSafe1761500000013, ConsentsKeysetIndex1761500000014, AuditLogAppendOnly1761500000015, ConsentsSharedIndex1761500000016, DefinerFunctionsHardening1761500000017, MembershipScopeHistory1761500000018, ReminderRecomputePending1761500000019, PaymentAggregators1761500000021, AdminNotifications1761500000022, PasswordAuth1761500000025, TrialAccountColumns1761500000026, SignupTrialTables1761500000027, SignupPassword1761500000028, OutboundMessagesEmailIndexes1761500000029, OutboundMessagesEmailRecipient1761500000030, PurgeNoticeChannels1761500000031, UsersAccountOrigin1761500000032, RetentionIndexes1761500000033, Parcours1761500000034, ParcoursImpactContributors1761500000035, ParcoursImpactFreezes1761500000036];

export function dataSourceOptions(url: string, extra: Partial<DataSourceOptions> = {}): DataSourceOptions {
  return {
    type: 'postgres',
    url,
    entities: ENTITIES,
    migrations: MIGRATIONS,
    migrationsTableName: 'typeorm_migrations',
    synchronize: false,
    installExtensions: false, // ids default to gen_random_uuid() (PostgreSQL 13+ core)
    migrationsRun: false,
    logging: ['error'],
    // Never wait forever: for a connection (connectionTimeoutMillis), for a statement or for a lock (session settings), so that a
    // stalled statement ends well before a push lease (SYNC_LEASE_MS) expires. See config.ts and .env.example.
    extra: {
      max: Number(process.env.DB_POOL_MAX || 10),
      connectionTimeoutMillis: config().dbConnectTimeoutMs,
      options: `-c statement_timeout=${config().dbStatementTimeoutMs} -c lock_timeout=${config().dbLockTimeoutMs} -c idle_in_transaction_session_timeout=${config().dbIdleInTxTimeoutMs}`,
    },
    ...extra,
  } as DataSourceOptions;
}

export function createDataSource(url = process.env.DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm'): DataSource {
  // Migrations and scripts: no statement / lock timeout (DDL on large tables can be slow).
  return new DataSource(dataSourceOptions(url, { extra: { max: 2 } }));
}

/**
 * Runs pending migrations. Connection = the OWNER account: MIGRATION_DATABASE_URL, else the given url / DATABASE_URL (single-account
 * development). With DB_APP_ROLE set, the grants of the application role are (re)applied afterwards, idempotently (app-role.ts).
 */
export async function runMigrations(url?: string): Promise<string[]> {
  const ds = createDataSource(url ?? (process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL));
  await ds.initialize();
  try {
    const done = await ds.runMigrations({ transaction: 'each' });
    if (process.env.DB_APP_ROLE) await applyAppRoleGrants(ds, process.env.DB_APP_ROLE);
    return done.map((m) => m.name);
  } finally {
    await ds.destroy();
  }
}
