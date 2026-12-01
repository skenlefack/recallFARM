import { INestApplication, Logger, ValidationError, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/error.filter';
import { Errors } from './common/errors';
import { ForbiddenKeysPipe } from './farms/forbidden-keys.pipe';
import { DataSource } from 'typeorm';
import { config } from './config';
import { assertLeastPrivilegeRole } from './database/app-role';
import { httpMetricsMiddleware } from './metrics/http-metrics.middleware';
import { MetricsService } from './metrics/metrics.service';
import { ParamsService } from './params/params.service';

function flatten(errors: ValidationError[], prefix = '', out: Record<string, string> = {}): Record<string, string> {
  for (const e of errors) {
    const path = prefix ? (/^\d+$/.test(e.property) ? `${prefix}[${e.property}]` : `${prefix}.${e.property}`) : e.property;
    if (e.constraints) {
      const c = Object.entries(e.constraints);
      out[path] = c.some(([k]) => k === 'whitelistValidation') ? 'champ non autorisé' : c.map(([, v]) => v).join('; ');
    }
    if (e.children?.length) flatten(e.children, path, out);
  }
  return out;
}

export async function createApp(opts: { databaseUrl?: string; logger?: boolean } = {}): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register({ databaseUrl: opts.databaseUrl }), {
    rawBody: true,
    logger: opts.logger === false ? false : ['error', 'warn', 'log'],
  });
  configureApp(app);
  return app;
}

/** Global pipes/filters/security shared by main, e2e tests and the OpenAPI export. */
export function configureApp(app: NestExpressApplication): void {
  const cfg = config();
  // req.ip = l'adresse ajoutee par le DERNIER proxy de la pile (gateway nginx : X-Forwarded-For = entree client + $remote_addr, ou $remote_addr
  // est l'IP reelle grace a set_real_ip_from) : les entrees de gauche, forgeables par le client, sont ignorees. Nombre de sauts explicite, jamais `true`.
  app.set('trust proxy', cfg.trustProxyHops);
  app.setGlobalPrefix('v1');
  // First middleware: also observes what the body parser refuses (400 invalid JSON, 413) and the requests dropped by the client.
  app.use(httpMetricsMiddleware(app.get(MetricsService)));
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.enableCors({ origin: cfg.corsOrigins, credentials: true, exposedHeaders: ['x-export-job-id', 'content-disposition'] });
  app.useBodyParser('json', { limit: '2mb' });
  app.useGlobalPipes(
    new ForbiddenKeysPipe(),
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: (errors) => Errors.validation(flatten(errors)),
    }),
  );
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableShutdownHooks();
}

export function buildOpenApi(app: INestApplication): OpenAPIObject {
  const doc = new DocumentBuilder()
    .setTitle('RecallFarm API')
    .setDescription('API du MVP RecallFarm — gestion d’élevage hors ligne d’abord (volaille, chiens). Erreurs : { error: { code, message, fields?, details? } }.')
    .setVersion('0.1.0')
    .addServer('/')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' })
    .build();
  return SwaggerModule.createDocument(app, doc, { operationIdFactory: (controller, method) => `${controller.replace(/Controller$/, '')}_${method}` });
}

/**
 * Background jobs started AFTER listen (main.ts), never awaited by the startup: reminder recomputations scheduled
 * by a source pack upgrade, resumed when a previous run was interrupted (revue v8 M-2). Resolves when done (tests).
 */
export async function startBackgroundJobs(app: NestExpressApplication): Promise<void> {
  try {
    await app.get(ParamsService).runPendingRecomputes();
  } catch (e) {
    Logger.error(`Recalcul des rappels en attente : ${(e as Error).message}`, 'Bootstrap');
  }
}

/** Loads source packs on start (idempotent, never recomputes reminders itself) and mounts Swagger UI on /v1/docs. */
export async function prepareRuntime(app: NestExpressApplication): Promise<void> {
  // Production : le role de connexion doit etre le role applicatif (ni superutilisateur, ni proprietaire des tables), revue v7-audit M-A2.
  if (config().production && !config().openapiExport) await assertLeastPrivilegeRole(app.get(DataSource));
  await app.get(ParamsService).ensureSourcePacks();
  // Swagger UI et openapi.json decrivent toute la surface de l'API : jamais publics en production (ENABLE_SWAGGER=1 pour une recette
  // fermee, derriere un acces restreint). Le contrat reste exporte dans apps/api/openapi.json par le script export-openapi.
  if (!config().production || process.env.ENABLE_SWAGGER === '1') {
    const doc = buildOpenApi(app);
    SwaggerModule.setup('v1/docs', app, doc, { jsonDocumentUrl: 'v1/openapi.json' });
  }
}
