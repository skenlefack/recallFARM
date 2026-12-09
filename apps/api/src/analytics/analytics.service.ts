import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Errors } from '../common/errors';

/**
 * Catalogue ferme des evenements de mesure d'usage (17 §5, EF-ANA-01, docs/contracts/analytique-usage.openapi.json 0.1.0). Identique a
 * AnalyticsEvent de apps/mobile/lib/core/analytics/analytics_catalogue.dart (tests/contract/analytique-usage lit ce bloc : noms seulement).
 */
export const EVENT_CATALOGUE = [
  'screen_view', 'reminder_confirmed', 'reminder_snoozed', 'login', 'signup',
  'animal_added', 'batch_created', 'health_event_created', 'sale_recorded',
  'sync_completed', 'subscription_started', 'app_opened', 'app_backgrounded',
] as const;

export type EventName = (typeof EVENT_CATALOGUE)[number];

/** Regle d'une valeur de props : un scalaire court (ensemble ferme, compteur borne, booleen, code), jamais un texte libre. */
export type PropRule =
  | { readonly kind: 'boolean' }
  | { readonly kind: 'integer'; readonly min: number; readonly max: number }
  | { readonly kind: 'enum'; readonly values: readonly string[] }
  | { readonly kind: 'code'; readonly pattern: RegExp; readonly maxLength: number };

const BOOL: PropRule = { kind: 'boolean' };
const COUNT: PropRule = { kind: 'integer', min: 0, max: 100_000 };
const OFFLINE = { offline: BOOL } as const;

/** Props permises par evenement (cles et regles du fragment, AnalyticsEvent*.props). Une cle absente d'ici est refusee. */
export const EVENT_PROPS: Readonly<Record<EventName, Readonly<Record<string, PropRule>>>> = {
  screen_view: { screen: { kind: 'code', pattern: /^E[0-9]{2}$/, maxLength: 8 } },
  reminder_confirmed: { channel: { kind: 'enum', values: ['app', 'notification', 'sms', 'ussd', 'whatsapp', 'voix'] }, offline: BOOL },
  reminder_snoozed: { days: { kind: 'integer', min: 0, max: 60 } },
  login: { method: { kind: 'enum', values: ['password', 'otp'] } },
  signup: {},
  animal_added: OFFLINE,
  batch_created: OFFLINE,
  health_event_created: OFFLINE,
  sale_recorded: OFFLINE,
  sync_completed: { pushed: COUNT, pulled: COUNT, held: COUNT, duration_ms: { kind: 'integer', min: 0, max: 3_600_000 } },
  subscription_started: { trial: BOOL },
  app_opened: { cold: BOOL },
  app_backgrounded: {},
};

export interface AnalyticsEvent {
  name: string;
  ts: string;
  props?: Record<string, unknown>;
}

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const isEventName = (n: string): n is EventName => own(EVENT_PROPS, n);

/** Message d'erreur d'une valeur, ou null si elle respecte la regle. */
export function propRuleError(rule: PropRule, v: unknown): string | null {
  switch (rule.kind) {
    case 'boolean':
      return typeof v === 'boolean' ? null : 'booleen attendu';
    case 'integer':
      return Number.isInteger(v) && (v as number) >= rule.min && (v as number) <= rule.max ? null : `entier de ${rule.min} a ${rule.max} attendu`;
    case 'enum':
      return typeof v === 'string' && rule.values.includes(v) ? null : `valeur attendue parmi : ${rule.values.join(', ')}`;
    case 'code':
      return typeof v === 'string' && v.length <= rule.maxLength && rule.pattern.test(v) ? null : `code attendu (${rule.pattern.source})`;
  }
}

/**
 * Erreurs de props du lot (chemin `events[i].props.cle`), vide si conforme. Un nom hors catalogue n'est pas juge ici (le DTO le refuse) ;
 * une cle absente des regles de l'evenement est refusee (jamais lue sur le prototype).
 */
export function analyticsBatchErrors(events: readonly AnalyticsEvent[]): Record<string, string> {
  const out: Record<string, string> = {};
  events.forEach((e, i) => {
    if (!isEventName(e.name)) return;
    const rules = EVENT_PROPS[e.name];
    for (const [k, v] of Object.entries(e.props ?? {})) {
      const err = own(rules, k) ? propRuleError(rules[k], v) : 'cle inconnue pour cet evenement';
      if (err) out[`events[${i}].props.${k}`] = err;
    }
  });
  return out;
}

/**
 * Requete d'insertion du lot : UNE requete multi-lignes (contrat : pas une requete par evenement). `device_id_hash` n'est jamais ecrit
 * (x-transition 0.1.0 : champ ignore).
 */
export function analyticsInsert(userId: string, events: readonly AnalyticsEvent[]): { sql: string; params: unknown[] } {
  const values: string[] = [];
  const params: unknown[] = [];
  for (const e of events) {
    const i = params.length;
    values.push(`($${i + 1}, NULL, $${i + 2}, $${i + 3}, $${i + 4})`);
    params.push(userId, e.name, e.ts, JSON.stringify(e.props ?? {}));
  }
  return { sql: `INSERT INTO analytics_events (user_id, device_id_hash, name, ts, props) VALUES ${values.join(', ')}`, params };
}

@Injectable()
export class AnalyticsService {
  private readonly logger = new Logger(AnalyticsService.name);

  constructor(private readonly ds: DataSource) {}

  /** Valide le lot entier (noms et props du catalogue) puis l'insere en une requete ; 422 et rien d'enregistre sinon. */
  async ingest(userId: string, events: AnalyticsEvent[]): Promise<{ accepted: number }> {
    const fields: Record<string, string> = {};
    events.forEach((e, i) => {
      if (!isEventName(e.name)) fields[`events[${i}].name`] = 'evenement hors catalogue';
    });
    Object.assign(fields, analyticsBatchErrors(events));
    if (Object.keys(fields).length) throw Errors.validation(fields, 'Evenements invalides');
    if (events.length) {
      const q = analyticsInsert(userId, events);
      await this.ds.query(q.sql, q.params);
    }
    this.logger.debug(`ingest: ${events.length} event(s)`);
    return { accepted: events.length };
  }
}
