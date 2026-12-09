import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import type { DataSource } from 'typeorm';
import { AppError } from '../common/errors';
import { ConsentDto } from './users.controller';
import { CLIENT_CONSENT_CHANNELS, CONSENT_CHANNELS, UsersService } from './users.service';

/**
 * EF-CON-01, BE-04 puis BE-04bis (inscription-essai 0.5.0) : `web` est un canal de consentement STOCKE (ecrit par le serveur a la creation d'un
 * compte par le site, POST /v1/auth/email/verify), mais un client ne peut pas le declarer : POST /v1/me/consents avec channel = web -> 422.
 */
describe('consents.channel', () => {
  const base = { scope: 'cgu_confidentialite', granted: true, text_version: 'cgu-2026-12' };
  const errorsFor = async (channel: unknown) => validate(plainToInstance(ConsentDto, { ...base, channel }));

  it('liste fermee des canaux stockes (vue) : app, ussd, agent, web', () => {
    expect([...CONSENT_CHANNELS]).toEqual(['app', 'ussd', 'agent', 'web']);
  });

  it('canaux declarables par un client : app, ussd, agent (jamais web)', () => {
    expect([...CLIENT_CONSENT_CHANNELS]).toEqual(['app', 'ussd', 'agent']);
  });

  it.each(['app', 'ussd', 'agent'])('accepte %s', async (channel) => {
    expect(await errorsFor(channel)).toHaveLength(0);
  });

  it.each(['web', 'sms', 'WEB', 'email', ''])('refuse %p', async (channel) => {
    const errors = await errorsFor(channel);
    expect(errors.map((e) => e.property)).toEqual(['channel']);
  });

  it('canal absent : accepte (defaut app cote service)', async () => {
    expect(await validate(plainToInstance(ConsentDto, base))).toHaveLength(0);
  });

  it('service : un canal web qui contournerait le DTO est refuse en 422 fields.channel, avant toute lecture', async () => {
    const ds = { getRepository: jest.fn(), query: jest.fn() };
    const svc = new UsersService(ds as unknown as DataSource, {} as never, {} as never, {} as never, {} as never);
    const user = { id: '7b0c0a52-6f0e-4c8e-9a43-0a3b7f3c1d11', phone: '+237690000001', platform_roles: [] };
    const err = await svc.addConsent(user, { ...base, channel: 'web' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).getStatus()).toBe(422);
    expect((err as AppError).getResponse()).toMatchObject({ error: { code: 'VALIDATION_ERROR', fields: { channel: expect.any(String) } } });
    expect(ds.getRepository).not.toHaveBeenCalled();
    expect(ds.query).not.toHaveBeenCalled();
  });
});
