/**
 * ADR-020 L (D-13) : limites AUTH-L01 a L09 sur le KV memoire, avec une horloge simulee. Les valeurs sont celles du contrat
 * (`x-rate-limits-auth`) ; le verrou ne depasse jamais 60 min ; les cles ne dependent pas de l'existence du compte.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { AppError } from '../common/errors';
import { KvService } from '../common/kv.service';
import { AUTH_LIMITS, AuthLimits, subjectKey } from './auth-limits';

const contract = JSON.parse(readFileSync(resolve(__dirname, '../../../../docs/contracts/auth-mot-de-passe.openapi.json'), 'utf8'))['x-rate-limits-auth'] as Record<string, Record<string, unknown>>;

const MIN = 60_000;
let limits: AuthLimits;
let kv: KvService;
const ID = subjectKey('+237690000001');

async function refusal(fn: () => Promise<void>): Promise<AppError | null> {
  try {
    await fn();
    return null;
  } catch (e) {
    return e as AppError;
  }
}
const retryOf = (e: AppError | null): number => ((e?.getResponse() as { error: { details: { retry_after_s: number } } }).error.details.retry_after_s);
const failures = async (n: number, id = ID, ip: string | undefined = '41.202.1.9') => {
  for (let i = 0; i < n; i++) await limits.registerLoginFailure(id, ip);
};

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-06T10:00:00Z') });
  kv = new KvService();
  limits = new AuthLimits(kv);
});
afterEach(() => jest.useRealTimers());

describe('valeurs du contrat', () => {
  it('le code reprend les nombres de x-rate-limits-auth', () => {
    expect(AUTH_LIMITS.identifierIp).toMatchObject({ limit: contract['AUTH-L01'].failures, windowMs: (contract['AUTH-L01'].window_min as number) * MIN });
    expect(AUTH_LIMITS.identifier).toMatchObject({ limit: contract['AUTH-L02'].failures, windowMs: (contract['AUTH-L02'].window_min as number) * MIN });
    expect([...AUTH_LIMITS.identifier.lockMinutes]).toEqual(contract['AUTH-L02'].lock_minutes);
    expect(Math.max(...AUTH_LIMITS.identifier.lockMinutes)).toBeLessThanOrEqual(contract.max_lock_minutes as unknown as number);
    expect([AUTH_LIMITS.ip15m.limit, AUTH_LIMITS.ip24h.limit]).toEqual(contract['AUTH-L03'].failures);
    expect(AUTH_LIMITS.prefix.limit).toBe(contract['AUTH-L04'].failures);
    expect(AUTH_LIMITS.account.limit).toBe(contract['AUTH-L06'].failures);
    expect([AUTH_LIMITS.forgotIdentifier1h.limit, AUTH_LIMITS.forgotIdentifier24h.limit]).toEqual(contract['AUTH-L07'].per_identifier);
    expect(AUTH_LIMITS.forgotIp.limit).toBe(contract['AUTH-L07'].per_ip_per_hour);
    expect(AUTH_LIMITS.invalidLinks.limit).toBe(contract['AUTH-L09'].invalid_links);
  });

  it('subjectKey : HMAC stable, jamais l identifiant en clair', () => {
    expect(subjectKey('+237690000001')).toBe(subjectKey('+237690000001'));
    expect(subjectKey('+237690000001')).not.toBe(subjectKey('+237690000002'));
    expect(subjectKey('+237690000001')).toMatch(/^[0-9a-f]{32}$/);
    expect(subjectKey('+237690000001')).not.toContain('237690000001');
  });
});

describe('AUTH-L01 identifiant + IP : 5 echecs / 15 min', () => {
  it('bloque apres 5 echecs, avec la fin exacte de la fenetre ; une autre IP et un autre identifiant passent ; se leve apres 15 min', async () => {
    await failures(4);
    await limits.assertLoginAllowed(ID, '41.202.1.9');
    await failures(1);
    const e = await refusal(() => limits.assertLoginAllowed(ID, '41.202.1.9'));
    expect(e?.getStatus()).toBe(429);
    expect(e?.getResponse()).toMatchObject({ error: { code: 'RATE_LIMITED', details: { rule: 'AUTH-RATE' } } });
    expect(retryOf(e)).toBe(900);
    await limits.assertLoginAllowed(ID, '41.202.2.9'); // autre IP
    await limits.assertLoginAllowed(subjectKey('autre'), '41.202.1.9'); // autre identifiant
    jest.advanceTimersByTime(14 * MIN);
    expect(retryOf(await refusal(() => limits.assertLoginAllowed(ID, '41.202.1.9')))).toBe(60);
    jest.advanceTimersByTime(MIN + 1);
    await limits.assertLoginAllowed(ID, '41.202.1.9');
  });

  it('un succes efface le couple identifiant + IP, pas les autres compteurs', async () => {
    await failures(5);
    await limits.clearLoginPair(ID, '41.202.1.9');
    await limits.assertLoginAllowed(ID, '41.202.1.9');
    await failures(4);
    await limits.assertLoginAllowed(ID, '41.202.1.9'); // compteur L01 reparti de zero
    await limits.clearLoginPair(ID, undefined); // sans IP : rien a effacer
  });
});

describe('AUTH-L02 identifiant toutes IP : 10 echecs puis verrou 15, 30, 60 min', () => {
  const ips = (i: number) => `41.${100 + i}.${i}.9`; // IP et prefixes differents : seul L02 joue

  async function series(): Promise<void> {
    for (let i = 0; i < 10; i++) await limits.registerLoginFailure(ID, ips(i));
  }

  it('verrou de 15 min a la dixieme erreur, meme pour une IP neuve ; puis 30 ; puis 60 ; jamais plus de 60', async () => {
    await series();
    let e = await refusal(() => limits.assertLoginAllowed(ID, '9.9.9.9'));
    expect(retryOf(e)).toBe(15 * 60);
    jest.advanceTimersByTime(15 * MIN + 1);
    await limits.assertLoginAllowed(ID, '9.9.9.9');
    await series();
    e = await refusal(() => limits.assertLoginAllowed(ID, '9.9.9.9'));
    expect(retryOf(e)).toBe(30 * 60);
    jest.advanceTimersByTime(30 * MIN + 1);
    await series();
    expect(retryOf(await refusal(() => limits.assertLoginAllowed(ID, '9.9.9.9')))).toBe(60 * 60);
    jest.advanceTimersByTime(60 * MIN + 1);
    await series();
    expect(retryOf(await refusal(() => limits.assertLoginAllowed(ID, '9.9.9.9')))).toBe(60 * 60); // plafonne
  });

  it('les paliers retombent apres 24 h sans nouvelle serie', async () => {
    await series();
    jest.advanceTimersByTime(25 * 60 * MIN);
    await series();
    expect(retryOf(await refusal(() => limits.assertLoginAllowed(ID, '9.9.9.9')))).toBe(15 * 60);
  });

  it('une reinitialisation efface compteurs, paliers et verrou (le titulaire a toujours une sortie)', async () => {
    await series();
    expect(await refusal(() => limits.assertLoginAllowed(ID, '9.9.9.9'))).not.toBeNull();
    await failures(4, ID, '41.202.1.9');
    await limits.clearIdentifiers([ID, subjectKey('mail@exemple.test')]);
    await limits.assertLoginAllowed(ID, '9.9.9.9');
    await limits.assertLoginAllowed(ID, '41.202.1.9'); // L01 aussi
    await series();
    expect(retryOf(await refusal(() => limits.assertLoginAllowed(ID, '9.9.9.9')))).toBe(15 * 60); // palier 1 : l histoire est effacee
  });
});

describe('AUTH-L03 / L04 par IP et par prefixe', () => {
  it('20 echecs / 15 min par IP, tous identifiants confondus', async () => {
    for (let i = 0; i < 20; i++) await limits.registerLoginFailure(subjectKey(`id${i}`), '41.202.1.9');
    expect(retryOf(await refusal(() => limits.assertLoginAllowed(subjectKey('neuf'), '41.202.1.9')))).toBe(900);
    await limits.assertLoginAllowed(subjectKey('neuf'), '41.202.1.10'); // autre IP du meme /24
  });

  it('100 echecs / 24 h par IP', async () => {
    for (let i = 0; i < 100; i++) {
      await limits.registerLoginFailure(subjectKey(`id${i}`), '41.202.1.9');
      if (i % 19 === 18) jest.advanceTimersByTime(16 * MIN); // la fenetre de 15 min se vide, pas celle de 24 h
    }
    expect(retryOf(await refusal(() => limits.assertLoginAllowed(subjectKey('neuf'), '41.202.1.9')))).toBeGreaterThan(900);
  });

  it('200 echecs / h par prefixe /24 (CGNAT) ; IPv6 : /64 et /48', async () => {
    for (let i = 0; i < 200; i++) await limits.registerLoginFailure(subjectKey(`id${i}`), `41.202.7.${(i % 250) + 1}`);
    expect(await refusal(() => limits.assertLoginAllowed(subjectKey('neuf'), '41.202.7.250'))).not.toBeNull();
    await limits.assertLoginAllowed(subjectKey('neuf'), '41.202.8.1');
    await failures(5, subjectKey('v6'), '2001:db8:1:1::1');
    expect(await refusal(() => limits.assertLoginAllowed(subjectKey('v6'), '2001:db8:1:1::2'))).not.toBeNull(); // meme /64
    await limits.assertLoginAllowed(subjectKey('v6'), '2001:db8:1:2::1'); // autre /64
  });

  it('IP absente ou illisible : seules les limites par identifiant jouent', async () => {
    await failures(5, ID, undefined);
    await failures(4, ID, 'pas-une-ip');
    await limits.assertLoginAllowed(ID, undefined); // 9 echecs : sous L02, et aucune limite par IP sans IP lisible
    await failures(1, ID, undefined);
    expect(await refusal(() => limits.assertLoginAllowed(ID, undefined))).not.toBeNull(); // 10e : verrou L02
  });
});

describe('AUTH-L06 compte', () => {
  it('5 echecs / 15 min puis 429 ; un succes efface', async () => {
    for (let i = 0; i < 4; i++) await limits.registerAccountFailure('user-1');
    await limits.assertAccountAllowed('user-1');
    await limits.registerAccountFailure('user-1');
    expect(retryOf(await refusal(() => limits.assertAccountAllowed('user-1')))).toBe(900);
    await limits.assertAccountAllowed('user-2');
    await limits.clearAccountFailures('user-1');
    await limits.assertAccountAllowed('user-1');
  });
});

describe('AUTH-L07 oubli et renvoi', () => {
  it('3 / h puis 5 / 24 h par identifiant : la reponse reste la meme, `send` devient faux ; les compteurs sont toujours touches', async () => {
    const sends: boolean[] = [];
    for (let i = 0; i < 4; i++) sends.push((await limits.takeLinkRequest(ID, `41.202.${i}.9`)).send);
    expect(sends).toEqual([true, true, true, false]);
    jest.advanceTimersByTime(61 * MIN);
    expect((await limits.takeLinkRequest(ID, '41.202.9.9')).send).toBe(true); // 5e de la journee
    expect((await limits.takeLinkRequest(ID, '41.202.9.9')).send).toBe(false); // 6e : plafond de 24 h (et 1 h)
    jest.advanceTimersByTime(61 * MIN);
    expect((await limits.takeLinkRequest(ID, '41.202.9.9')).send).toBe(false); // l heure est vide, pas la journee
    jest.advanceTimersByTime(24 * 60 * MIN);
    expect((await limits.takeLinkRequest(ID, '41.202.9.9')).send).toBe(true);
  });

  it('10 / h par IP : 429 AUTH-RATE ; sans IP lisible, pas de limite par IP', async () => {
    for (let i = 0; i < 10; i++) await limits.takeLinkRequest(subjectKey(`id${i}`), '41.202.1.9');
    expect(retryOf(await refusal(async () => void (await limits.takeLinkRequest(subjectKey('onze'), '41.202.1.9'))))).toBeGreaterThan(3500);
    for (let i = 0; i < 12; i++) await limits.takeLinkRequest(subjectKey(`sans-ip${i}`), undefined);
  });
});

describe('AUTH-L09 liens invalides', () => {
  it('20 liens invalides / h par IP puis 429 ; sans IP lisible : aucune limite', async () => {
    for (let i = 0; i < 19; i++) await limits.registerInvalidLink('41.202.1.9');
    await limits.assertLinkAllowed('41.202.1.9');
    await limits.registerInvalidLink('41.202.1.9');
    expect(retryOf(await refusal(() => limits.assertLinkAllowed('41.202.1.9')))).toBe(3600);
    await limits.assertLinkAllowed('41.202.1.10');
    await limits.registerInvalidLink(undefined);
    await limits.assertLinkAllowed(undefined);
  });
});

describe('budget d e-mails du jour (SIG-L12)', () => {
  it('au dela du plafond, rien ne part', async () => {
    expect(await limits.takeEmailBudget(2, true)).toBe(true);
    expect(await limits.takeEmailBudget(2, true)).toBe(true);
    expect(await limits.takeEmailBudget(2, true)).toBe(false);
  });

  it('seul un e-mail reel consomme le budget : les demandes sans envoi touchent une cle leurre et ne l entament pas', async () => {
    for (let i = 0; i < 10; i++) expect(await limits.takeEmailBudget(2, false)).toBe(false);
    expect(await limits.takeEmailBudget(2, true)).toBe(true);
    expect(await limits.takeEmailBudget(2, true)).toBe(true);
    expect(await limits.takeEmailBudget(2, true)).toBe(false);
  });

  it('demande deja refusee par la limite IP : les compteurs de l identifiant ne bougent pas', async () => {
    for (let i = 0; i < 10; i++) await limits.takeLinkRequest(subjectKey(`autre${i}`), '41.202.1.9');
    for (let i = 0; i < 5; i++) expect(await refusal(async () => void (await limits.takeLinkRequest(ID, '41.202.1.9')))).not.toBeNull();
    // Depuis une autre IP, l identifiant a encore tout son quota : 3 envois puis plus rien.
    const sends: boolean[] = [];
    for (let i = 0; i < 4; i++) sends.push((await limits.takeLinkRequest(ID, `41.203.${i}.9`)).send);
    expect(sends).toEqual([true, true, true, false]);
  });
});
