import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import type { DataSource, EntityManager } from 'typeorm';
import type { AuditEntry, AuditService } from '../audit/audit.service';
import { PatchMeDto } from './users.controller';
import { UsersService } from './users.service';

/**
 * EF-ANA-01, BE-13 (analytique-usage 0.1.0, PatchMeAnalyticsDto) : PATCH /v1/me accepte `analytics_opt_out` (booleen), seul ou avec
 * language et name ; ecrit users.analytics_opt_out et un audit (le champ seulement, jamais d'autre donnee), dans la meme transaction.
 */
describe('PatchMeDto.analytics_opt_out', () => {
  it.each([true, false])('accepte %p, seul', async (v) => {
    expect(await validate(plainToInstance(PatchMeDto, { analytics_opt_out: v }))).toHaveLength(0);
  });

  it('accepte avec language et name', async () => {
    expect(await validate(plainToInstance(PatchMeDto, { analytics_opt_out: true, language: 'fr', name: 'Awa' }))).toHaveLength(0);
  });

  it.each(['oui', 1, null, 'true'])('refuse %p', async (v) => {
    const errors = await validate(plainToInstance(PatchMeDto, { analytics_opt_out: v }));
    expect(errors.map((e) => e.property)).toEqual(['analytics_opt_out']);
  });
});

describe('UsersService.patch : analytics_opt_out', () => {
  const user = { id: '0f5c3b8e-8a1d-4a51-9a8e-3f0f6f1c2b10', phone: '+237690000001', platform_roles: [] as string[] };
  const build = (stored: boolean) => {
    const row = { id: user.id, analytics_opt_out: stored, full_name: 'Awa', locale: 'fr', country: 'CM', default_currency: 'XAF' };
    const saved: Array<Record<string, unknown>> = [];
    const audits: AuditEntry[] = [];
    const manager = { getRepository: () => ({ save: async (u: Record<string, unknown>) => (saved.push({ ...u }), u) }) } as unknown as EntityManager;
    const ds = {
      getRepository: () => ({ findOne: async () => row }),
      transaction: async (fn: (m: EntityManager) => Promise<unknown>) => fn(manager),
    } as unknown as DataSource;
    const audit = { record: async (e: AuditEntry, m?: EntityManager) => (expect(m).toBe(manager), audits.push(e)) } as unknown as AuditService;
    const svc = new UsersService(ds, {} as never, {} as never, {} as never, audit);
    jest.spyOn(svc, 'me').mockResolvedValue({ id: user.id } as Awaited<ReturnType<UsersService['me']>>);
    return { svc, saved, audits };
  };

  it('desinscription : colonne ecrite, un audit « champ seulement » dans la transaction', async () => {
    const { svc, saved, audits } = build(false);
    await svc.patch(user, { analytics_opt_out: true });
    expect(saved).toEqual([expect.objectContaining({ analytics_opt_out: true })]);
    expect(audits).toEqual([{ entity: 'users', entity_id: user.id, action: 'update', actor: user, actor_role: 'utilisateur', diff: { field: 'analytics_opt_out' } }]);
  });

  it('reprise (false) : colonne ecrite, audit', async () => {
    const { svc, saved, audits } = build(true);
    await svc.patch(user, { analytics_opt_out: false, language: 'en' });
    expect(saved).toEqual([expect.objectContaining({ analytics_opt_out: false, locale: 'en' })]);
    expect(audits).toHaveLength(1);
  });

  it('meme valeur ou champ absent : aucun audit', async () => {
    const same = build(true);
    await same.svc.patch(user, { analytics_opt_out: true });
    expect(same.audits).toEqual([]);
    const absent = build(false);
    await absent.svc.patch(user, { name: 'Binta' });
    expect(absent.audits).toEqual([]);
    expect(absent.saved).toEqual([expect.objectContaining({ analytics_opt_out: false, full_name: 'Binta' })]);
  });
});
