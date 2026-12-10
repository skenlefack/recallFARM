import { Global, Logger, Module, forwardRef } from '@nestjs/common';
import { AlertsController } from './alerts/alerts.controller';
import { AlertsService } from './alerts/alerts.service';
import { AdminPaymentsController } from './billing/admin-payments.controller';
import { BillingController } from './billing/billing.controller';
import { BillingService } from './billing/billing.service';
import { TrialService } from './billing/trial.service';
import { TRIAL_STARTER } from './users/trial-starter';
import { TrialController } from './users/me-trial.controller';
import { MeTrialService } from './users/me-trial.service';
import { ReadOnlyPolicy, WriteTargetResolver } from './billing/read-only';
import { EntitlementsService } from './billing/entitlements.service';
import { PaymentAggregatorsModule } from './billing/aggregators/aggregators.module';
import { PaymentOpsService } from './billing/payment-ops.service';
import { PaymentsScheduler } from './billing/payments.scheduler';
import { AccountNoticesScheduler } from './billing/notices/account-notices.scheduler';
import { AccountNoticesService } from './billing/notices/account-notices.service';
import { PurgeNoticeSender } from './billing/purge-notice/purge-notice.sender';
import { PurgeNoticeController } from './billing/purge-notice/purge-notice-seen.controller';
import { PurgeNoticeSeenService } from './billing/purge-notice/purge-notice-seen.service';
import { ConnectorPaymentProvider, PAYMENT_PROVIDER, SimulatorPaymentProvider } from './billing/payment.providers';
import { PaymentRegistry } from './billing/aggregators/aggregator.registry';
import { paymentAlertSink, PrimedPaymentProvider } from './billing/aggregators/aggregator.payment-provider';
import { MetricsService } from './metrics/metrics.service';
import { RegistryAggregatorSource } from './billing/aggregators/aggregator.source';
import { isProductionEnv } from './common/env';
import { assertUssdLockBackend, CONNECTOR_REGISTRY, ConnectorRegistry } from './connectors/connector-registry';
import { ConnectorsController } from './connectors/connectors.controller';
import { AuditService } from './audit/audit.service';
import { AccessService } from './common/access.service';
import { TokenService } from './common/auth';
import { KeysService } from './common/keys.service';
import { KvService } from './common/kv.service';
import { config } from './config';
import { DevController } from './dev/dev.controller';
import { FarmsController } from './farms/farms.controller';
import { FarmsService } from './farms/farms.service';
import { GenealogyController } from './genealogy/genealogy.controller';
import { CertificatesService } from './health/certificates.service';
import { HealthController } from './health/health.controller';
import { HealthEventsService } from './health/health-events.service';
import { RemindersService } from './health/reminders.service';
import { ReminderRecomputeScheduler } from './health/reminder-recompute.scheduler';
import { SubjectsService } from './health/subjects.service';
import { TasksService } from './health/tasks.service';
import { ImportsExportsController } from './imports-exports/imports-exports.controller';
import { InboxController } from './inbox/inbox.controller';
import { JournalController } from './journal/journal.controller';
import { JournalService } from './journal/journal.service';
import { LivestockController } from './livestock/livestock.controller';
import { LivestockService } from './livestock/livestock.service';
import { ParcoursFarmModule } from './livestock/parcours/parcours.module';
import { MiscController } from './misc/misc.controller';
import { InboundController } from './notifications/inbound.controller';
import { MessagingService } from './notifications/messaging.service';
import { NotificationsScheduler } from './notifications/notifications.scheduler';
import { InboundService } from './notifications/inbound.service';
import { UssdSessionService } from './notifications/ussd-session.service';
import {
  ConnectorEmailProvider,
  ConnectorMessageProvider,
  EMAIL_PROVIDER,
  EmailProvider,
  HttpSmsProvider,
  SimulatorEmailProvider,
  SimulatorSmsProvider,
  SimulatorWhatsAppProvider,
  SMS_PROVIDER,
  WHATSAPP_PROVIDER,
} from './notifications/providers';
import { OrganisationsController } from './organisations/organisations.controller';
import { OrganisationsService } from './organisations/organisations.service';
import { ParcoursOrgController } from './organisations/parcours-org.controller';
import { ParcoursOrgService } from './organisations/parcours-org.service';
import { ParamsController } from './params/params.controller';
import { ParamsService } from './params/params.service';
import { StockSalesController } from './stock-sales/stock-sales.controller';
import { StockSalesService } from './stock-sales/stock-sales.service';
import { StudioController } from './studio/studio.controller';
import { StudioService } from './studio/studio.service';
import { SyncController } from './sync/sync.controller';
import { SyncService } from './sync/sync.service';
import { AdminAnalyticsController } from './analytics/analytics.controller';
import { AnalyticsService } from './analytics/analytics.service';
import { AggregationService } from './analytics/aggregation.service';
import { ParcoursImpactService } from './analytics/parcours-impact/parcours-impact.service';
import { ParcoursImpactScheduler } from './analytics/parcours-impact/parcours-impact.scheduler';
import { AuthLimits } from './users/auth-limits';
import { AuthPasswordService } from './users/auth-password.service';
import { PublicCatalogController } from './users/public-catalog.controller';
import { SignupController } from './users/signup.controller';
import { SignupLimits } from './users/signup-limits';
import { SignupOpenGuard } from './users/signup-open.guard';
import { SignupService } from './users/signup.service';
import { AuthService } from './users/auth.service';
import { PasswordHasher } from './users/password-hasher.service';
import { RetentionService } from './users/retention.service';
import { AuthController, DataRegistryController, MeController } from './users/users.controller';
import { UsersService } from './users/users.service';

/** Cross-cutting services: KV/locks (Redis or memory), Ed25519 keys, JWT, access control. */
@Global()
@Module({ providers: [KvService, KeysService, TokenService, AccessService, AuditService], exports: [KvService, KeysService, TokenService, AccessService, AuditService] })
export class CommonModule {}

/** Parameter packs: loading, signature, resolution with provenance, manifest. */
@Global()
@Module({ providers: [ParamsService], controllers: [ParamsController], exports: [ParamsService] })
export class ParamsModule {}

/** Connector routed for a messaging channel; fails fast at start-up when the configuration is incomplete. */
function routedMessaging(registry: ConnectorRegistry, channel: 'sms' | 'whatsapp'): ConnectorMessageProvider {
  const name = registry.route(channel);
  const found = name ? registry.get(name) : null;
  const spec = found?.spec[channel];
  if (!found || !spec) throw new Error(`${channel.toUpperCase()}_PROVIDER=connector mais routing.${channel} absent de PROVIDERS_CONFIG(_FILE)`);
  return new ConnectorMessageProvider(found.client, spec);
}

/**
 * E-mail adapter: the simulator, or the connector routed for "email". Fails fast at start-up when the route, the channel or the
 * sender (connector `email.from`, else EMAIL_FROM) is missing: no e-mail could leave otherwise.
 */
export function emailProviderFor(registry: ConnectorRegistry, cfg: { emailProvider: string; emailFrom: string }): EmailProvider {
  if (cfg.emailProvider !== 'connector') {
    // In production the simulator sends nothing: login codes asked by e-mail become decoys (AuthService), said once at start-up.
    if (isProductionEnv()) new Logger('Email').error("EMAIL_PROVIDER n'est pas connector en production : aucun e-mail ne part, les codes demandes par e-mail sont des leurres");
    return new SimulatorEmailProvider();
  }
  const name = registry.route('email');
  const found = name ? registry.get(name) : null;
  const spec = found?.spec.email;
  if (!found || !spec) throw new Error('EMAIL_PROVIDER=connector mais routing.email absent de PROVIDERS_CONFIG(_FILE)');
  const from = spec.from ?? cfg.emailFrom;
  if (!from) throw new Error(`EMAIL_PROVIDER=connector : expediteur absent (connectors.${name}.email.from ou EMAIL_FROM)`);
  return new ConnectorEmailProvider(found.client, spec, from);
}

/** Channel adapters (simulator | HTTP | declarative connector, ADR-002) + outbound journal. */
@Global()
@Module({
  providers: [
    {
      provide: CONNECTOR_REGISTRY,
      useFactory: () => {
        const registry = ConnectorRegistry.fromEnv();
        assertUssdLockBackend(registry);
        return registry;
      },
    },
    {
      provide: SMS_PROVIDER,
      inject: [CONNECTOR_REGISTRY],
      useFactory: (registry: ConnectorRegistry) => {
        const p = config().smsProvider;
        if (p === 'connector') return routedMessaging(registry, 'sms');
        return p === 'http' ? new HttpSmsProvider() : new SimulatorSmsProvider();
      },
    },
    {
      provide: WHATSAPP_PROVIDER,
      inject: [CONNECTOR_REGISTRY],
      useFactory: (registry: ConnectorRegistry) =>
        config().whatsappProvider === 'connector' ? routedMessaging(registry, 'whatsapp') : new SimulatorWhatsAppProvider(),
    },
    {
      provide: EMAIL_PROVIDER,
      inject: [CONNECTOR_REGISTRY],
      useFactory: (registry: ConnectorRegistry) => emailProviderFor(registry, config()),
    },
    MessagingService,
  ],
  exports: [MessagingService, SMS_PROVIDER, WHATSAPP_PROVIDER, EMAIL_PROVIDER, CONNECTOR_REGISTRY],
})
export class MessagingModule {}

/** Plans, checkout, payments (simulator | declarative connectors), subscriptions, signed entitlements. */
@Global()
@Module({
  imports: [PaymentAggregatorsModule],
  providers: [
    EntitlementsService,
    TrialService,
    ReadOnlyPolicy,
    WriteTargetResolver,
    BillingService,
    PaymentOpsService,
    PaymentsScheduler,
    // Account notices by e-mail (BB-04 a, x-account-notices): nothing is sent while TRIAL_ENFORCEMENT=off.
    AccountNoticesService,
    AccountNoticesScheduler,
    // Purge notice (BB-04 b): called by the purge command (DI-02, vague 4), never by a route or a scheduler.
    PurgeNoticeSender,
    // POST /v1/me/purge-notice/seen (BB-04 c): acknowledgement of the display of the purge notice.
    PurgeNoticeSeenService,
    {
      // Connector mode: the registry (providers file UNION database, ADR-017) routes and executes; the simulator stays the default.
      provide: PAYMENT_PROVIDER,
      inject: [PaymentRegistry, CONNECTOR_REGISTRY, RegistryAggregatorSource, MetricsService],
      useFactory: (registry: PaymentRegistry, files: ConnectorRegistry, source: RegistryAggregatorSource, metrics: MetricsService) =>
        // R7 (PAY-REDIRECT-HOST): the provider's alert sink counts on rf_payment_redirect_refused_total{connector}.
        config().paymentProvider !== 'connector' ? new SimulatorPaymentProvider() : new PrimedPaymentProvider(registry, new ConnectorPaymentProvider(files, source, paymentAlertSink(metrics))),
    },
  ],
  controllers: [BillingController, AdminPaymentsController, PurgeNoticeController],
  exports: [EntitlementsService, TrialService, ReadOnlyPolicy, WriteTargetResolver, BillingService, PaymentOpsService, PurgeNoticeSender],
})
export class BillingModule {}

/**
 * The trial port of the auth flows (TRIAL_STARTER, src/users/trial-starter.ts) is satisfied by the real TrialService of the global BillingModule (BB-01,
 * BE-02): otp/verify and email/verify start the trial through it. Without this binding AuthService and SignupService refuse to start in production.
 */
@Module({
  providers: [
    UsersService, AuthService, AuthPasswordService, SignupService, SignupLimits, SignupOpenGuard, AuthLimits, PasswordHasher, RetentionService,
    MeTrialService,
    { provide: TRIAL_STARTER, useExisting: TrialService },
  ],
  controllers: [AuthController, SignupController, PublicCatalogController, MeController, TrialController, DataRegistryController],
  exports: [UsersService],
})
export class UsersModule {}

@Module({ providers: [AnalyticsService, AggregationService, ParcoursImpactService, ParcoursImpactScheduler], controllers: [AdminAnalyticsController], exports: [AnalyticsService, ParcoursImpactService] })
export class AnalyticsModule {}

@Module({ providers: [FarmsService], controllers: [FarmsController], exports: [FarmsService] })
export class FarmsModule {}

/** Health events, protocols, reminder engine, tasks, certificates. */
@Module({
  providers: [SubjectsService, RemindersService, ReminderRecomputeScheduler, HealthEventsService, TasksService, CertificatesService],
  controllers: [HealthController],
  exports: [SubjectsService, RemindersService, HealthEventsService, TasksService],
})
export class HealthModule {}

/** Alerts + remote-monitoring demo (telemetry ingestion, live view, escalation). */
@Module({ providers: [AlertsService], controllers: [AlertsController], exports: [AlertsService] })
export class AlertsModule {}

@Module({ imports: [HealthModule], providers: [LivestockService], controllers: [LivestockController], exports: [LivestockService] })
export class LivestockModule {}

@Module({ imports: [HealthModule, LivestockModule, AlertsModule], providers: [JournalService], controllers: [JournalController], exports: [JournalService] })
export class JournalModule {}

@Module({ imports: [HealthModule], providers: [StockSalesService], controllers: [StockSalesController], exports: [StockSalesService] })
export class StockSalesModule {}

@Module({ imports: [HealthModule, StockSalesModule], controllers: [InboxController] })
export class InboxModule {}

/** Scheduler (J-7/J-1/J/J+3, quiet hours, caps) and inbound SMS / USSD. */
@Module({
  // The aggregators of the database answer the callback route of ConnectorsController (AGGREGATOR_SOURCE): imported where it is used.
  imports: [HealthModule, JournalModule, PaymentAggregatorsModule],
  providers: [NotificationsScheduler, InboundService, UssdSessionService],
  controllers: [InboundController, ConnectorsController],
  exports: [NotificationsScheduler],
})
export class NotificationsModule {}

/** Organisations; Structure views of the breeding paths (BB-PARC-01) write the org pack draft through the studio. */
@Module({ imports: [forwardRef(() => StudioModule)], providers: [OrganisationsService, ParcoursOrgService], controllers: [OrganisationsController, ParcoursOrgController] })
export class OrganisationsModule {}

@Module({ controllers: [GenealogyController] })
export class GenealogyModule {}

@Module({ imports: [HealthModule], providers: [StudioService], controllers: [StudioController], exports: [StudioService] })
export class StudioModule {}

@Module({ imports: [FarmsModule, LivestockModule, JournalModule, HealthModule, StockSalesModule, ParcoursFarmModule], providers: [SyncService], controllers: [SyncController] })
export class SyncModule {}

export { ParcoursFarmModule };

@Module({ controllers: [ImportsExportsController] })
export class ImportsExportsModule {}

@Module({ controllers: [MiscController] })
export class MiscModule {}

@Module({ imports: [NotificationsModule], controllers: [DevController] })
export class DevModule {}
