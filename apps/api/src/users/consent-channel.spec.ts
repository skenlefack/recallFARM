import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { ConsentDto } from './users.controller';
import { CONSENT_CHANNELS } from './users.service';

/** EF-CON-01, BE-04 : le canal `web` (inscription du site) est un canal de consentement valide. */
describe('consents.channel', () => {
  const base = { scope: 'cgu_confidentialite', granted: true, text_version: 'cgu-2026-12' };
  const errorsFor = async (channel: unknown) => validate(plainToInstance(ConsentDto, { ...base, channel }));

  it('liste fermee : app, ussd, agent, web', () => {
    expect([...CONSENT_CHANNELS]).toEqual(['app', 'ussd', 'agent', 'web']);
  });

  it.each(['app', 'ussd', 'agent', 'web'])('accepte %s', async (channel) => {
    expect(await errorsFor(channel)).toHaveLength(0);
  });

  it.each(['sms', 'WEB', 'email', ''])('refuse %p', async (channel) => {
    const errors = await errorsFor(channel);
    expect(errors.map((e) => e.property)).toEqual(['channel']);
  });

  it('canal absent : accepte (defaut app cote service)', async () => {
    expect(await validate(plainToInstance(ConsentDto, base))).toHaveLength(0);
  });
});
