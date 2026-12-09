import { readFileSync } from 'fs';
import { join } from 'path';
import type { DataSource } from 'typeorm';
import { AppError } from '../common/errors';
import {
  AnalyticsService,
  analyticsBatchErrors,
  analyticsInsert,
  EVENT_CATALOGUE,
  EVENT_PROPS,
  propRuleError,
} from './analytics.service';

/**
 * EF-ANA-01 (BE-13, docs/contracts/analytique-usage.openapi.json 0.1.0) : catalogue ferme des evenements ET de leurs props. Une valeur est un
 * scalaire court (ensemble ferme, compteur borne, booleen), jamais un texte libre. Le lot est refuse en entier (le controleur ne stocke rien).
 */
const TS = '2026-12-09T08:00:00Z';
const ev = (name: string, props?: Record<string, unknown>) => ({ name, ts: TS, ...(props ? { props } : {}) });

describe('EVENT_PROPS : catalogue des props, aligne sur le fragment', () => {
  it('chaque evenement du catalogue a ses regles, et aucune regle hors catalogue', () => {
    expect(Object.keys(EVENT_PROPS).sort()).toEqual([...EVENT_CATALOGUE].sort());
  });

  it('cles par evenement = celles du contrat (analytique-usage 0.1.0)', () => {
    const F = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', '..', 'docs', 'contracts', 'analytique-usage.openapi.json'), 'utf8')) as {
      components: { schemas: Record<string, { oneOf?: Array<{ $ref: string }>; properties?: Record<string, { const?: string; properties?: Record<string, unknown> }> }> };
    };
    const S = F.components.schemas;
    const contract = Object.fromEntries(
      S.AnalyticsEventDto.oneOf!.map((r) => {
        const s = S[r.$ref.split('/').pop()!];
        return [s.properties!.name.const!, Object.keys(s.properties!.props.properties!).sort()];
      }),
    );
    const api = Object.fromEntries(Object.entries(EVENT_PROPS).map(([n, p]) => [n, Object.keys(p).sort()]));
    expect(api).toEqual(contract);
  });
});

describe('propRuleError : une regle par valeur', () => {
  it('booleen', () => {
    expect(propRuleError({ kind: 'boolean' }, true)).toBeNull();
    expect(propRuleError({ kind: 'boolean' }, false)).toBeNull();
    expect(propRuleError({ kind: 'boolean' }, 'true')).toMatch(/booleen/);
    expect(propRuleError({ kind: 'boolean' }, null)).toMatch(/booleen/);
  });

  it('entier borne', () => {
    const r = { kind: 'integer', min: 0, max: 60 } as const;
    expect(propRuleError(r, 0)).toBeNull();
    expect(propRuleError(r, 60)).toBeNull();
    expect(propRuleError(r, 61)).toMatch(/0 a 60/);
    expect(propRuleError(r, -1)).toMatch(/0 a 60/);
    expect(propRuleError(r, 1.5)).toMatch(/0 a 60/);
    expect(propRuleError(r, '3')).toMatch(/0 a 60/);
  });

  it('ensemble ferme', () => {
    const r = { kind: 'enum', values: ['password', 'otp'] } as const;
    expect(propRuleError(r, 'otp')).toBeNull();
    expect(propRuleError(r, 'OTP')).toMatch(/password, otp/);
    expect(propRuleError(r, 1)).toMatch(/password, otp/);
  });

  it('code court (jamais un texte libre)', () => {
    const r = { kind: 'code', pattern: /^E[0-9]{2}$/, maxLength: 8 } as const;
    expect(propRuleError(r, 'E50')).toBeNull();
    expect(propRuleError(r, 'Accueil')).toMatch(/code/);
    expect(propRuleError(r, 'E50'.padEnd(9, '0'))).toMatch(/code/);
    expect(propRuleError(r, 50)).toMatch(/code/);
  });
});

describe('analyticsBatchErrors : props par evenement, lot entier', () => {
  it('lot conforme : aucune erreur (props absentes, vides ou partielles permises)', () => {
    expect(
      analyticsBatchErrors([
        ev('screen_view', { screen: 'E50' }),
        ev('sync_completed', { pushed: 3, pulled: 10, held: 0, duration_ms: 1200 }),
        ev('signup'),
        ev('signup', {}),
        ev('reminder_confirmed', { channel: 'ussd' }),
        ev('login', { method: 'password' }),
        ev('app_opened', { cold: true }),
      ]),
    ).toEqual({});
  });

  it('cle inconnue : erreur au chemin events[i].props.cle', () => {
    expect(analyticsBatchErrors([ev('signup'), ev('login', { method: 'password', phone: '+237690000001' })])).toEqual({
      'events[1].props.phone': expect.stringMatching(/inconnue/),
    });
  });

  it('evenement sans props (signup, app_backgrounded) : toute cle refusee', () => {
    expect(Object.keys(analyticsBatchErrors([ev('signup', { source: 'x' }), ev('app_backgrounded', { a: 1 })]))).toEqual([
      'events[0].props.source',
      'events[1].props.a',
    ]);
  });

  it('valeur hors regle : chaque erreur rapportee', () => {
    expect(
      analyticsBatchErrors([ev('reminder_snoozed', { days: 61 }), ev('screen_view', { screen: 'Accueil' }), ev('animal_added', { offline: 'oui' })]),
    ).toEqual({
      'events[0].props.days': expect.any(String),
      'events[1].props.screen': expect.any(String),
      'events[2].props.offline': expect.any(String),
    });
  });

  it('nom hors catalogue : laisse au DTO (aucune regle de props appliquee ici)', () => {
    expect(analyticsBatchErrors([ev('page_view', { x: 1 })])).toEqual({});
  });

  it('cle heritee du prototype : refusee comme inconnue (jamais lue sur Object.prototype)', () => {
    const props = JSON.parse('{"toString": 1}') as Record<string, unknown>;
    expect(Object.keys(analyticsBatchErrors([ev('login', props)]))).toEqual(['events[0].props.toString']);
  });
});

describe('analyticsInsert : une seule requete multi-lignes, device_id_hash jamais ecrit', () => {
  it('parametres par evenement, props {} par defaut, device_id_hash NULL', () => {
    const q = analyticsInsert('u1', [ev('signup'), ev('login', { method: 'otp' })]);
    expect(q.sql).toBe('INSERT INTO analytics_events (user_id, device_id_hash, name, ts, props) VALUES ($1, NULL, $2, $3, $4), ($5, NULL, $6, $7, $8)');
    expect(q.params).toEqual(['u1', 'signup', TS, '{}', 'u1', 'login', TS, '{"method":"otp"}']);
  });
});

describe('AnalyticsService.ingest', () => {
  const build = () => {
    const ds = { query: jest.fn().mockResolvedValue([]) };
    return { ds, svc: new AnalyticsService(ds as unknown as DataSource) };
  };

  it('lot conforme : une seule requete, accepted = taille du lot', async () => {
    const { ds, svc } = build();
    await expect(svc.ingest('u1', [ev('signup'), ev('app_opened', { cold: false })])).resolves.toEqual({ accepted: 2 });
    expect(ds.query).toHaveBeenCalledTimes(1);
  });

  it('nom inconnu ou props hors regle : 422, rien enregistre', async () => {
    const { ds, svc } = build();
    for (const bad of [[ev('page_view')], [ev('login', { phone: 'x' })]]) {
      const err = await svc.ingest('u1', bad).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).getStatus()).toBe(422);
    }
    expect(ds.query).not.toHaveBeenCalled();
  });

  it('lot vide : rien a ecrire', async () => {
    const { ds, svc } = build();
    await expect(svc.ingest('u1', [])).resolves.toEqual({ accepted: 0 });
    expect(ds.query).not.toHaveBeenCalled();
  });
});
