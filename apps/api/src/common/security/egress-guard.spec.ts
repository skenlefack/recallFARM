import { generateKeyPairSync, randomBytes, sign as edSign } from 'node:crypto';
import * as http from 'node:http';
import * as https from 'node:https';
import type { AddressInfo } from 'node:net';
import type { LookupAddress } from 'node:dns';
import {
  ALLOWED_HOSTS_ENV,
  assertEgressStartupSafe,
  assertSafeTlsOptions,
  classifyAddress,
  createEgressFetch,
  createRedactor,
  EGRESS_MAX_RESPONSE_BYTES,
  egressRequest,
  EgressError,
  EgressPolicy,
  guardedLookup,
  parseAllowedHosts,
  REDACTED,
  Resolver,
  safeUrlForLog,
} from './egress-guard';

// ---------- Certificat de test fabrique en DER avec node:crypto (aucune dependance, aucun PEM dans le depot) ----------
function derLen(n: number): Buffer {
  if (n < 128) return Buffer.from([n]);
  const b: number[] = [];
  for (let x = n; x > 0; x >>= 8) b.unshift(x & 255);
  return Buffer.from([0x80 | b.length, ...b]);
}
const tlv = (t: number, ...c: Buffer[]) => {
  const v = Buffer.concat(c);
  return Buffer.concat([Buffer.from([t]), derLen(v.length), v]);
};
const seq = (...c: Buffer[]) => tlv(0x30, ...c);
function oid(s: string): Buffer {
  const p = s.split('.').map(Number);
  const out = [40 * p[0] + p[1]];
  for (const x of p.slice(2)) {
    const st = [x & 127];
    for (let y = x >> 7; y > 0; y >>= 7) st.unshift((y & 127) | 128);
    out.push(...st);
  }
  return tlv(0x06, Buffer.from(out));
}
const utcTime = (d: Date) => tlv(0x17, Buffer.from(`${d.toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`));

function testCert(dns: string): { cert: string; key: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const name = seq(tlv(0x31, seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(dns)))));
  const alg = seq(oid('1.2.840.10045.4.3.2'));
  const now = Date.now();
  const san = seq(oid('2.5.29.17'), tlv(0x04, seq(tlv(0x82, Buffer.from(dns)))));
  const serial = randomBytes(8);
  serial[0] = 0x11;
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, serial),
    alg,
    name,
    seq(utcTime(new Date(now - 3_600_000)), utcTime(new Date(now + 86_400_000))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, seq(san)),
  );
  const der = seq(tbs, alg, tlv(0x03, Buffer.concat([Buffer.from([0]), edSign('sha256', tbs, privateKey)])));
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

// ---------- Serveur TLS local ----------
const HOST = 'pay.example.test';
const PUBLIC_IP = '203.0.114.10'; // unicast global (hors 203.0.113/24)
type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

interface TestServer {
  port: number;
  hits: string[];
  cert: string;
  close(): Promise<void>;
}

async function startServer(handler: Handler, certFor = HOST): Promise<TestServer> {
  const c = testCert(certFor);
  const hits: string[] = [];
  const srv = https.createServer({ cert: c.cert, key: c.key }, (req, res) => {
    hits.push(`${req.method} ${req.url}`);
    handler(req, res);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return {
    port: (srv.address() as AddressInfo).port,
    hits,
    cert: c.cert,
    close: () =>
      new Promise<void>((r) => {
        srv.closeAllConnections();
        srv.close(() => r());
      }),
  };
}

/** Resolveur simule : renvoie les adresses donnees et compte les appels. */
function fakeResolver(addresses: LookupAddress[] | Error): Resolver & { calls: Array<{ host: string; all: unknown }> } {
  const calls: Array<{ host: string; all: unknown }> = [];
  const fn = ((host: string, options: { all?: boolean }, cb: (e: NodeJS.ErrnoException | null, a: LookupAddress[]) => void) => {
    calls.push({ host, all: options.all });
    if (addresses instanceof Error) setImmediate(() => cb(addresses as NodeJS.ErrnoException, []));
    else setImmediate(() => cb(null, addresses));
  }) as Resolver & { calls: typeof calls };
  fn.calls = calls;
  return fn;
}

const LOOP: LookupAddress[] = [{ address: '127.0.0.1', family: 4 }];

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof EgressError) return e.code;
    throw e;
  }
  throw new Error('aucune erreur');
}

function policy(srv: TestServer | null, over: Partial<EgressPolicy> = {}): EgressPolicy {
  return { allowedHosts: srv ? [`${HOST}:${srv.port}`] : [HOST], ...over };
}

const loopbackForTest = (srv: TestServer) => ({ allowAddress: (ip: string) => ip === '127.0.0.1', ca: srv.cert });

// =====================================================================================================================

describe('classifyAddress : unicast global seulement (ADR-017 D3)', () => {
  it.each([
    ['8.8.8.8', 'global'],
    ['203.0.114.10', 'global'],
    ['41.202.207.1', 'global'],
    ['2001:4860:4860::8888', 'global'],
    ['2a00:1450:4007:80f::200e', 'global'],
    ['0.0.0.0', 'this-network'],
    ['0.1.2.3', 'this-network'],
    ['10.0.0.5', 'private'],
    ['172.16.0.1', 'private'],
    ['172.31.255.255', 'private'],
    ['192.168.1.1', 'private'],
    ['100.64.0.1', 'cgnat'],
    ['100.127.255.254', 'cgnat'],
    ['127.0.0.1', 'loopback'],
    ['127.255.255.254', 'loopback'],
    ['169.254.169.254', 'link-local'],
    ['192.0.0.8', 'ietf-protocol'],
    ['192.0.2.1', 'documentation'],
    ['198.51.100.7', 'documentation'],
    ['203.0.113.9', 'documentation'],
    ['192.88.99.1', '6to4-relay'],
    ['198.18.0.1', 'benchmark'],
    ['198.19.255.255', 'benchmark'],
    ['224.0.0.1', 'multicast'],
    ['239.255.255.250', 'multicast'],
    ['240.0.0.1', 'reserved'],
    ['255.255.255.255', 'broadcast'],
    ['::', 'unspecified'],
    ['::1', 'loopback'],
    ['::ffff:10.0.0.1', 'ipv4-mapped'],
    ['::ffff:8.8.8.8', 'ipv4-mapped'],
    ['::ffff:7f00:1', 'ipv4-mapped'],
    ['64:ff9b::a00:1', 'nat64'],
    ['64:ff9b::808:808', 'nat64'],
    ['64:ff9b:1::1', 'nat64'],
    ['fc00::1', 'unique-local'],
    ['fd00:ec2::254', 'unique-local'],
    ['fe80::1', 'link-local'],
    ['ff02::1', 'multicast'],
    ['::10.0.0.1', 'non-global'],
    ['100::1', 'non-global'],
    ['2001:db8::1', 'documentation'],
    ['3fff::1', 'documentation'],
    ['2001::1', 'ietf-protocol'],
    ['2002:a00:1::1', '6to4'],
    ['fe80::1%eth0', 'invalid'],
    ['pay.example.test', 'invalid'],
    ['', 'invalid'],
    ['1.2.3', 'invalid'],
    ['010.0.0.1', 'invalid'],
  ])('%s -> %s', (ip, expected) => {
    expect(classifyAddress(ip)).toBe(expected);
  });
});

describe('guardedLookup : toutes les adresses verifiees, all vrai ou faux', () => {
  const run = (lookup: ReturnType<typeof guardedLookup>, all: boolean) =>
    new Promise<{ err: NodeJS.ErrnoException | null; address: unknown; family?: number }>((resolve) =>
      lookup(HOST, { all, family: 0 }, (err, address, family) => resolve({ err, address, family })),
    );

  it('all: true -> toutes les adresses ; all: false -> la premiere et sa famille', async () => {
    const addrs: LookupAddress[] = [
      { address: PUBLIC_IP, family: 4 },
      { address: '2001:4860:4860::8888', family: 6 },
    ];
    const r = fakeResolver(addrs);
    expect((await run(guardedLookup(r), true)).address).toEqual(addrs);
    const one = await run(guardedLookup(r), false);
    expect(one).toEqual({ err: null, address: PUBLIC_IP, family: 4 });
    // Le resolveur est toujours interroge avec all: true, quel que soit l'appel.
    expect(r.calls).toEqual([
      { host: HOST, all: true },
      { host: HOST, all: true },
    ]);
  });

  it.each([true, false])('une adresse privee parmi plusieurs -> refus (all=%s)', async (all) => {
    const r = fakeResolver([
      { address: PUBLIC_IP, family: 4 },
      { address: '10.0.0.5', family: 4 },
    ]);
    const res = await run(guardedLookup(r), all);
    expect(res.err).toBeInstanceOf(EgressError);
    expect((res.err as EgressError).code).toBe('EGRESS_ADDRESS');
    expect(res.err!.message).not.toContain('10.0.0.5');
    expect(res.err!.message).toContain('private');
  });

  it('NAT64 et ::ffff: refuses', async () => {
    for (const address of ['64:ff9b::a9fe:a9fe', '::ffff:169.254.169.254']) {
      const res = await run(guardedLookup(fakeResolver([{ address, family: 6 }])), true);
      expect((res.err as EgressError).code).toBe('EGRESS_ADDRESS');
    }
  });

  it('erreur DNS et reponse vide -> EGRESS_DNS sans le message brut', async () => {
    const e = Object.assign(new Error('getaddrinfo ENOTFOUND secret.internal'), { code: 'ENOTFOUND' });
    const r1 = await run(guardedLookup(fakeResolver(e)), true);
    expect((r1.err as EgressError).code).toBe('EGRESS_DNS');
    expect(r1.err!.message).toBe('resolution DNS impossible (ENOTFOUND)');
    const r2 = await run(guardedLookup(fakeResolver(new Error('x'))), true);
    expect(r2.err!.message).toBe('resolution DNS impossible (inconnue)');
    const r3 = await run(guardedLookup(fakeResolver([])), false);
    expect((r3.err as EgressError).code).toBe('EGRESS_DNS');
  });

  it('transmet family et hints au resolveur', async () => {
    const seen: unknown[] = [];
    const r = ((_h: string, o: unknown, cb: (e: null, a: LookupAddress[]) => void) => {
      seen.push(o);
      cb(null, [{ address: PUBLIC_IP, family: 4 }]);
    }) as unknown as Resolver;
    await new Promise((res) => guardedLookup(r)(HOST, { family: 4, hints: 32 }, res as never));
    expect(seen).toEqual([{ all: true, family: 4, hints: 32 }]);
  });

  it('resolveur par defaut : dns.lookup (localhost -> loopback refuse, sans reseau)', async () => {
    const loc = await new Promise<NodeJS.ErrnoException | null>((r) => guardedLookup()('localhost', { all: true }, (e) => r(e)));
    expect((loc as EgressError).code).toBe('EGRESS_ADDRESS');
  });
});

describe('parseAllowedHosts et demarrage (PAYMENT_ALLOWED_HOSTS, rejectUnauthorized)', () => {
  it('lit une liste, en minuscules, avec port facultatif', () => {
    expect(parseAllowedHosts(' API.Nokash.app, pay.example.test:8443\nx.y ')).toEqual(['api.nokash.app', 'pay.example.test:8443', 'x.y']);
    expect(parseAllowedHosts('api.nokash.app:443')).toEqual(['api.nokash.app']);
    expect(parseAllowedHosts(undefined)).toEqual([]);
    expect(parseAllowedHosts('')).toEqual([]);
  });

  it.each(['*.nokash.app', 'https://api.nokash.app', '10.0.0.1', '[::1]', 'localhost', 'api.nokash.app/x', 'a..b', 'api.nokash.app:0', 'api.nokash.app:70000', 'api.nokash.app:', '-a.b', 'a.1'])(
    'refuse %s',
    (h) => {
      let err: EgressError | undefined;
      try {
        parseAllowedHosts(h);
      } catch (e) {
        err = e as EgressError;
      }
      expect(err?.code).toBe('EGRESS_CONFIG');
    },
  );

  it('refuse NODE_TLS_REJECT_UNAUTHORIZED=0 au demarrage', () => {
    expect(() => assertEgressStartupSafe({ NODE_TLS_REJECT_UNAUTHORIZED: '0' })).toThrow(EgressError);
    expect(assertEgressStartupSafe({ [ALLOWED_HOSTS_ENV]: 'api.nokash.app' })).toEqual(['api.nokash.app']);
    expect(assertEgressStartupSafe({ NODE_TLS_REJECT_UNAUTHORIZED: '1' })).toEqual([]);
  });

  it('assertEgressStartupSafe lit process.env par defaut', () => {
    const saved = process.env[ALLOWED_HOSTS_ENV];
    process.env[ALLOWED_HOSTS_ENV] = 'api.nokash.app';
    try {
      expect(assertEgressStartupSafe()).toEqual(['api.nokash.app']);
    } finally {
      if (saved === undefined) delete process.env[ALLOWED_HOSTS_ENV];
      else process.env[ALLOWED_HOSTS_ENV] = saved;
    }
  });

  it.each([
    ['rejectUnauthorized false', { rejectUnauthorized: false, servername: HOST }],
    ['rejectUnauthorized absent', { servername: HOST }],
    ['checkServerIdentity remplace', { rejectUnauthorized: true, servername: HOST, checkServerIdentity: () => undefined }],
    ['servername different', { rejectUnauthorized: true, servername: 'autre.test' }],
    ['agent partage', { rejectUnauthorized: true, servername: HOST, agent: https.globalAgent }],
  ])('assertSafeTlsOptions refuse : %s', (_l, o) => {
    expect(() => assertSafeTlsOptions(o as https.RequestOptions, HOST)).toThrow(EgressError);
  });
});

describe('egressRequest : refus avant tout appel', () => {
  it.each([
    ['http', 'http://pay.example.test/x', 'EGRESS_SCHEME'],
    ['ftp', 'ftp://pay.example.test/x', 'EGRESS_SCHEME'],
    ['hote hors liste', 'https://evil.example/x', 'EGRESS_HOST'],
    ['sous-domaine', 'https://a.pay.example.test/x', 'EGRESS_HOST'],
    ['point final', 'https://pay.example.test./x', 'EGRESS_HOST'],
    ['IPv4 litterale', 'https://10.0.0.1/x', 'EGRESS_HOST'],
    ['IPv6 litterale', 'https://[::1]/x', 'EGRESS_HOST'],
    ['identifiants dans l URL', 'https://u:p@pay.example.test/x', 'EGRESS_HOST'],
    ['port non declare', 'https://pay.example.test:8443/x', 'EGRESS_HOST'],
    ['URL invalide', 'not a url', 'EGRESS_HOST'],
  ])('%s -> %s, resolveur jamais appele', async (_l, url, expected) => {
    const r = fakeResolver(LOOP);
    expect(await codeOf(egressRequest(url, {}, policy(null), { resolve: r }))).toBe(expected);
    expect(r.calls).toEqual([]);
  });

  it('le message d un hote refuse ne cite ni l hote ni l URL (exfiltration par sous-domaine)', async () => {
    let err: EgressError | undefined;
    try {
      await egressRequest('https://s3cr3t-value.evil.example/p?k=s3cr3t-value', {}, policy(null));
    } catch (e) {
      err = e as EgressError;
    }
    expect(err?.message).not.toContain('s3cr3t');
    expect(err?.host).toBeNull();
  });

  it.each([
    ['delai nul', { timeoutMs: 0 }],
    ['delai > 25 s', { timeoutMs: 25_001 }],
    ['taille nulle', { maxResponseBytes: 0 }],
    ['taille > 1 Mo', { maxResponseBytes: EGRESS_MAX_RESPONSE_BYTES + 1 }],
  ])('politique invalide : %s -> EGRESS_CONFIG', async (_l, over) => {
    expect(await codeOf(egressRequest(`https://${HOST}/`, {}, policy(null, over)))).toBe('EGRESS_CONFIG');
  });

  it('en-tete host, corps non pris en charge, delai d appel invalide -> EGRESS_CONFIG', async () => {
    const r = fakeResolver(LOOP);
    expect(await codeOf(egressRequest(`https://${HOST}/`, { headers: { Host: 'internal' } }, policy(null), { resolve: r }))).toBe('EGRESS_CONFIG');
    expect(await codeOf(egressRequest(`https://${HOST}/`, { body: { a: 1 } as unknown as string }, policy(null), { resolve: r }))).toBe('EGRESS_CONFIG');
    expect(await codeOf(egressRequest(`https://${HOST}/`, { timeoutMs: -1 }, policy(null), { resolve: r }))).toBe('EGRESS_CONFIG');
    expect(await codeOf(egressRequest(`https://${HOST}/`, { headers: { a: 'x\r\ninjecte: 1' } }, policy(null), { resolve: r }))).toBe('EGRESS_CONFIG');
    expect(await codeOf(egressRequest(`https://${HOST}/`, { method: 'GE T' }, policy(null), { resolve: r }))).toBe('EGRESS_CONFIG');
    for (const bad of ['a\x01b', 'a\x7fb', 'a\x00b']) {
      let err: unknown;
      try {
        await egressRequest(`https://${HOST}/`, { headers: [['x-a', bad]] }, policy(null), { resolve: r });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(EgressError);
      expect((err as EgressError).code).toBe('EGRESS_CONFIG');
    }
    expect(r.calls).toEqual([]);
  });

  it('crochets de test refuses hors NODE_ENV=test (pas de contournement en production)', async () => {
    const saved = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(await codeOf(egressRequest(`https://${HOST}/`, {}, policy(null), { test: { allowAddress: () => true } }))).toBe('EGRESS_CONFIG');
    } finally {
      process.env.NODE_ENV = saved;
    }
  });

  it('sans liste dans la politique : PAYMENT_ALLOWED_HOSTS ; sans deps : resolveur systeme (jamais atteint ici)', async () => {
    const saved = process.env[ALLOWED_HOSTS_ENV];
    process.env[ALLOWED_HOSTS_ENV] = 'api.nokash.app';
    try {
      expect(await codeOf(egressRequest(`https://${HOST}/`, {}, {}))).toBe('EGRESS_HOST');
      expect(await codeOf(createEgressFetch({})('http://api.nokash.app/'))).toBe('EGRESS_SCHEME');
    } finally {
      if (saved === undefined) delete process.env[ALLOWED_HOSTS_ENV];
      else process.env[ALLOWED_HOSTS_ENV] = saved;
    }
  });

  it('hote:443 dans la liste (env ou politique) admis comme hote', async () => {
    const r = fakeResolver([{ address: '10.0.0.1', family: 4 }]);
    // Admis par la liste : on va jusqu'a la resolution, refusee ensuite (adresse privee).
    expect(await codeOf(egressRequest(`https://${HOST}/x`, {}, { allowedHosts: parseAllowedHosts(`${HOST}:443`) }, { resolve: r }))).toBe('EGRESS_ADDRESS');
    expect(await codeOf(egressRequest(`https://${HOST}:443/x`, {}, { allowedHosts: [`${HOST.toUpperCase()}:443`] }, { resolve: r }))).toBe('EGRESS_ADDRESS');
    expect(r.calls).toHaveLength(2);
  });

  it('erreur synchrone de https.request -> EgressError, jamais une erreur brute', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const spy = jest.spyOn(require('node:https') as typeof https, 'request').mockImplementation(() => {
      throw Object.assign(new TypeError('Invalid character in header content ["x-a"] valeur-secrete'), { code: 'ERR_INVALID_CHAR' });
    });
    try {
      let err: unknown;
      try {
        await egressRequest(`https://${HOST}/`, {}, policy(null), { resolve: fakeResolver(LOOP) });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(EgressError);
      expect((err as EgressError).code).toBe('EGRESS_CONFIG');
      expect((err as EgressError).message).toBe('requete refusee (ERR_INVALID_CHAR)');
    } finally {
      spy.mockRestore();
    }
  });

  it('signal deja annule -> EGRESS_ABORTED', async () => {
    const ac = new AbortController();
    ac.abort();
    expect(await codeOf(egressRequest(`https://${HOST}/`, { signal: ac.signal }, policy(null), { resolve: fakeResolver(LOOP) }))).toBe('EGRESS_ABORTED');
  });
});

describe('egressRequest : vrai serveur TLS local', () => {
  let srv: TestServer;
  let other: TestServer;
  let wrongName: TestServer;

  beforeAll(async () => {
    other = await startServer((_q, res) => res.end('interne'));
    srv = await startServer((req, res) => {
      const u = req.url ?? '/';
      if (u === '/ok') {
        let body = '';
        req.on('data', (c: Buffer) => (body += c.toString()));
        req.on('end', () => {
          res.setHeader('content-type', 'application/json');
          res.setHeader('set-cookie', ['a=1', 'b=2']);
          res.end(JSON.stringify({ method: req.method, body, ae: req.headers['accept-encoding'], cl: req.headers['content-length'] }));
        });
      } else if (u === '/redirect') {
        res.writeHead(302, { location: `https://${HOST}:${other.port}/interne` });
        res.end();
      } else if (u === '/big') {
        const chunk = Buffer.alloc(64 * 1024, 0x61);
        let sent = 0;
        const push = () => {
          while (sent <= EGRESS_MAX_RESPONSE_BYTES) {
            sent += chunk.length;
            if (!res.write(chunk)) return void res.once('drain', push);
          }
          res.end();
        };
        push();
      } else if (u === '/big-declared') {
        res.writeHead(200, { 'content-length': String(EGRESS_MAX_RESPONSE_BYTES + 1) });
        res.write('x');
      } else if (u === '/exact') {
        res.end(Buffer.alloc(EGRESS_MAX_RESPONSE_BYTES, 0x62));
      } else if (u === '/slow') {
        res.writeHead(200);
        res.write('debut');
      } else if (u === '/gzip') {
        res.writeHead(200, { 'content-encoding': 'gzip' });
        res.end('x');
      } else if (u === '/weird') {
        res.writeHead(999);
        res.end();
      } else if (u === '/cut') {
        res.writeHead(200, { 'content-length': '100' });
        res.write('partiel');
        setTimeout(() => res.socket?.destroy(), 20);
      } else if (u === '/nocontent') {
        res.writeHead(204);
        res.end();
      } else if (u === '/500') {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end('panne');
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    wrongName = await startServer((_q, res) => res.end('mauvais nom'), 'other.example.test');
  });

  afterAll(async () => {
    await Promise.all([srv.close(), other.close(), wrongName.close()]);
  });

  it('200 : corps, statut, en-tetes ; POST avec content-length ; accept-encoding identity ; une seule resolution', async () => {
    const r = fakeResolver(LOOP);
    const res = await egressRequest(
      `https://${HOST}:${srv.port}/ok`,
      { method: 'POST', headers: { 'content-type': 'application/json', 'accept-encoding': 'gzip' }, body: '{"a":"é"}' },
      policy(srv),
      { resolve: r, test: loopbackForTest(srv) },
    );
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/json');
    expect(res.headers['set-cookie']).toBe('a=1, b=2');
    expect(JSON.parse(res.body.toString())).toEqual({ method: 'POST', body: '{"a":"é"}', ae: 'identity', cl: String(Buffer.byteLength('{"a":"é"}')) });
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0].host).toBe(HOST);
  });

  it('corps binaire Uint8Array accepte', async () => {
    const res = await egressRequest(`https://${HOST}:${srv.port}/ok`, { method: 'PUT', body: new Uint8Array([104, 105]) }, policy(srv), {
      resolve: fakeResolver(LOOP),
      test: loopbackForTest(srv),
    });
    expect(JSON.parse(res.body.toString()).body).toBe('hi');
  });

  it('SANS le crochet de test, 127.0.0.1 est refuse : DNS vers une adresse interne -> EGRESS_ADDRESS, serveur jamais contacte', async () => {
    const before = srv.hits.length;
    expect(await codeOf(egressRequest(`https://${HOST}:${srv.port}/ok`, {}, policy(srv), { resolve: fakeResolver(LOOP), test: { ca: srv.cert } }))).toBe(
      'EGRESS_ADDRESS',
    );
    expect(srv.hits.length).toBe(before);
  });

  it('DNS qui renvoie une adresse publique ET une privee -> refus, serveur jamais contacte', async () => {
    const before = srv.hits.length;
    const r = fakeResolver([
      { address: '127.0.0.1', family: 4 },
      { address: '10.1.2.3', family: 4 },
    ]);
    expect(await codeOf(egressRequest(`https://${HOST}:${srv.port}/ok`, {}, policy(srv), { resolve: r, test: loopbackForTest(srv) }))).toBe(
      'EGRESS_ADDRESS',
    );
    expect(srv.hits.length).toBe(before);
  });

  it('redirection 302 -> EGRESS_REDIRECT, la cible n est jamais contactee, Location non citee', async () => {
    let err: EgressError | undefined;
    try {
      await egressRequest(`https://${HOST}:${srv.port}/redirect`, {}, policy(srv), { resolve: fakeResolver(LOOP), test: loopbackForTest(srv) });
    } catch (e) {
      err = e as EgressError;
    }
    expect(err?.code).toBe('EGRESS_REDIRECT');
    expect(err?.message).not.toContain('interne');
    expect(other.hits).toEqual([]);
  });

  it('certificat pour un autre nom -> EGRESS_TLS (verification sur le nom d hote, pas sur l adresse)', async () => {
    let err: EgressError | undefined;
    try {
      await egressRequest(`https://${HOST}:${wrongName.port}/`, {}, policy(wrongName), {
        resolve: fakeResolver(LOOP),
        test: { allowAddress: (ip) => ip === '127.0.0.1', ca: wrongName.cert },
      });
    } catch (e) {
      err = e as EgressError;
    }
    expect(err?.code).toBe('EGRESS_TLS');
    expect(err?.message).toBe('certificat refuse (ERR_TLS_CERT_ALTNAME_INVALID)');
    expect(err?.message).not.toContain('127.0.0.1');
  });

  it('certificat non approuve (autorite inconnue) -> EGRESS_TLS', async () => {
    expect(
      await codeOf(
        egressRequest(`https://${HOST}:${srv.port}/ok`, {}, policy(srv), { resolve: fakeResolver(LOOP), test: { allowAddress: (ip) => ip === '127.0.0.1' } }),
      ),
    ).toBe('EGRESS_TLS');
  });

  it('options passees a https.request : rejectUnauthorized true, servername = hote, lookup epingle, agent dedie', async () => {
    // L'objet d'import est en lecture seule : on espionne le module lui-meme, que la garde lit a chaque appel.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const spy = jest.spyOn(require('node:https') as typeof https, 'request');
    try {
      await egressRequest(`https://${HOST}:${srv.port}/ok`, {}, policy(srv), { resolve: fakeResolver(LOOP), test: loopbackForTest(srv) });
      const opts = spy.mock.calls[0][0] as https.RequestOptions;
      expect(opts.rejectUnauthorized).toBe(true);
      expect(opts.servername).toBe(HOST);
      expect(opts.host).toBe(HOST);
      expect(typeof opts.lookup).toBe('function');
      expect(opts.agent).toBe(false);
      expect(opts.minVersion).toBe('TLSv1.2');
    } finally {
      spy.mockRestore();
    }
  });

  it('reponse au-dela de 1 Mo -> EGRESS_TOO_LARGE (flux et content-length annonce)', async () => {
    const deps = { resolve: fakeResolver(LOOP), test: loopbackForTest(srv) };
    expect(await codeOf(egressRequest(`https://${HOST}:${srv.port}/big`, {}, policy(srv), deps))).toBe('EGRESS_TOO_LARGE');
    expect(await codeOf(egressRequest(`https://${HOST}:${srv.port}/big-declared`, {}, policy(srv), deps))).toBe('EGRESS_TOO_LARGE');
    const exact = await egressRequest(`https://${HOST}:${srv.port}/exact`, {}, policy(srv), deps);
    expect(exact.body.length).toBe(EGRESS_MAX_RESPONSE_BYTES);
    expect(await codeOf(egressRequest(`https://${HOST}:${srv.port}/ok`, {}, policy(srv, { maxResponseBytes: 10 }), deps))).toBe('EGRESS_TOO_LARGE');
  });

  it('delai borne -> EGRESS_TIMEOUT (politique et appel) ; AbortSignal.timeout -> EGRESS_TIMEOUT ; abort -> EGRESS_ABORTED', async () => {
    const deps = { resolve: fakeResolver(LOOP), test: loopbackForTest(srv) };
    expect(await codeOf(egressRequest(`https://${HOST}:${srv.port}/slow`, {}, policy(srv, { timeoutMs: 150 }), deps))).toBe('EGRESS_TIMEOUT');
    expect(await codeOf(egressRequest(`https://${HOST}:${srv.port}/slow`, { timeoutMs: 150 }, policy(srv), deps))).toBe('EGRESS_TIMEOUT');
    expect(await codeOf(egressRequest(`https://${HOST}:${srv.port}/slow`, { signal: AbortSignal.timeout(150) }, policy(srv), deps))).toBe('EGRESS_TIMEOUT');
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 150);
    expect(await codeOf(egressRequest(`https://${HOST}:${srv.port}/slow`, { signal: ac.signal }, policy(srv), deps))).toBe('EGRESS_ABORTED');
  });

  it('content-encoding compresse refuse (pas de bombe) ; statut hors 200-599 refuse ; coupure -> EGRESS_NETWORK', async () => {
    const deps = { resolve: fakeResolver(LOOP), test: loopbackForTest(srv) };
    expect(await codeOf(egressRequest(`https://${HOST}:${srv.port}/gzip`, {}, policy(srv), deps))).toBe('EGRESS_ENCODING');
    expect(await codeOf(egressRequest(`https://${HOST}:${srv.port}/weird`, {}, policy(srv), deps))).toBe('EGRESS_NETWORK');
    expect(await codeOf(egressRequest(`https://${HOST}:${srv.port}/cut`, {}, policy(srv), deps))).toBe('EGRESS_NETWORK');
  });

  it('connexion refusee -> EGRESS_NETWORK sans adresse ni port dans le message', async () => {
    const closed = await startServer((_q, res) => res.end());
    const port = closed.port;
    await closed.close();
    let err: EgressError | undefined;
    try {
      await egressRequest(`https://${HOST}:${port}/`, {}, policy(closed), { resolve: fakeResolver(LOOP), test: loopbackForTest(closed) });
    } catch (e) {
      err = e as EgressError;
    }
    expect(err?.code).toBe('EGRESS_NETWORK');
    expect(err?.message).toBe('erreur reseau (ECONNREFUSED)');
    expect(err?.host).toBe(HOST);
  });

  it('proxy hors pilote : HTTPS_PROXY est ignore, la connexion reste directe vers l adresse verifiee', async () => {
    const proxyHits: string[] = [];
    const proxy = http.createServer((q, s) => {
      proxyHits.push(q.url ?? '');
      s.end();
    });
    proxy.on('connect', (q, sock) => {
      proxyHits.push(`CONNECT ${q.url}`);
      sock.destroy();
    });
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
    const saved = { h: process.env.HTTPS_PROXY, n: process.env.NODE_USE_ENV_PROXY };
    process.env.HTTPS_PROXY = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
    process.env.NODE_USE_ENV_PROXY = '1';
    try {
      const res = await egressRequest(`https://${HOST}:${srv.port}/ok`, {}, policy(srv), { resolve: fakeResolver(LOOP), test: loopbackForTest(srv) });
      expect(res.status).toBe(200);
      expect(proxyHits).toEqual([]);
    } finally {
      for (const [k, v] of [['HTTPS_PROXY', saved.h], ['NODE_USE_ENV_PROXY', saved.n]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      await new Promise<void>((r) => proxy.close(() => r()));
    }
  });

  describe('createEgressFetch : enveloppe fetchLike pour ConnectorHttp (I-09)', () => {
    it('rend une Response ; 500 rendu tel quel ; 204 sans corps', async () => {
      const f = createEgressFetch(policy(srv), { resolve: fakeResolver(LOOP), test: loopbackForTest(srv) });
      const ok = await f(new URL(`https://${HOST}:${srv.port}/ok`), { method: 'POST', body: 'grant_type=client_credentials', headers: new Headers({ a: 'b' }) });
      expect(ok.ok).toBe(true);
      expect(((await ok.json()) as { body: string }).body).toBe('grant_type=client_credentials');
      const ko = await f(`https://${HOST}:${srv.port}/500`);
      expect(ko.status).toBe(500);
      expect(await ko.text()).toBe('panne');
      const nc = await f(`https://${HOST}:${srv.port}/nocontent`, { method: 'DELETE' });
      expect(nc.status).toBe(204);
      expect(await nc.text()).toBe('');
    });

    it('URLSearchParams accepte ; Request et autres corps refuses ; redirect jamais suivi', async () => {
      const f = createEgressFetch(policy(srv), { resolve: fakeResolver(LOOP), test: loopbackForTest(srv) });
      const r = await f(`https://${HOST}:${srv.port}/ok`, { method: 'POST', body: new URLSearchParams({ a: '1 2' }) });
      expect(((await r.json()) as { body: string }).body).toBe('a=1+2');
      expect(await codeOf(f(new Request(`https://${HOST}:${srv.port}/ok`) as unknown as string))).toBe('EGRESS_CONFIG');
      expect(await codeOf(f(`https://${HOST}:${srv.port}/ok`, { method: 'POST', body: new Blob(['x']) }))).toBe('EGRESS_CONFIG');
      expect(await codeOf(f(`https://${HOST}:${srv.port}/redirect`, { redirect: 'follow' }))).toBe('EGRESS_REDIRECT');
      expect(other.hits).toEqual([]);
    });

    it('lit PAYMENT_ALLOWED_HOSTS si la politique ne donne pas de liste', async () => {
      const saved = process.env[ALLOWED_HOSTS_ENV];
      process.env[ALLOWED_HOSTS_ENV] = 'api.nokash.app';
      try {
        const f = createEgressFetch({}, { resolve: fakeResolver(LOOP) });
        expect(await codeOf(f(`https://${HOST}:${srv.port}/ok`))).toBe('EGRESS_HOST');
      } finally {
        if (saved === undefined) delete process.env[ALLOWED_HOSTS_ENV];
        else process.env[ALLOWED_HOSTS_ENV] = saved;
      }
    });
  });
});

describe('Masquage : valeurs resolues et formes encodees, sans casse (ADR-017 D2)', () => {
  const SECRET = 'Ab/Cd+Ef=Gh?Ij&Kl Mn"Op\\Qr-é01';

  it('masque la valeur brute, en majuscules ou minuscules', () => {
    const red = createRedactor([SECRET]);
    expect(red(`x ${SECRET} y`)).toBe(`x ${REDACTED} y`);
    expect(red(`x ${SECRET.toUpperCase()} y`)).toBe(`x ${REDACTED} y`);
    expect(red(`x ${SECRET.toLowerCase()} y`)).toBe(`x ${REDACTED} y`);
  });

  it.each([
    ['encodeURIComponent', encodeURIComponent(SECRET)],
    ['encodeURIComponent minuscule', encodeURIComponent(SECRET).toLowerCase()],
    ['encodeURI', encodeURI(SECRET)],
    ['formulaire', new URLSearchParams({ a: SECRET }).toString().slice(2)],
    ['double encodage', encodeURIComponent(encodeURIComponent(SECRET))],
    ['JSON', JSON.stringify(SECRET).slice(1, -1)],
    ['JSON ASCII', JSON.stringify(SECRET).slice(1, -1).replace(/[\u0080-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)],
    ['hex', Buffer.from(SECRET).toString('hex')],
    ['HEX', Buffer.from(SECRET).toString('hex').toUpperCase()],
    ['base64', Buffer.from(SECRET).toString('base64')],
    ['base64url', Buffer.from(SECRET).toString('base64url')],
  ])('masque la forme %s', (_l, form) => {
    const out = createRedactor([SECRET])(`avant ${form} apres`);
    expect(out).toContain(REDACTED);
    expect(out).not.toContain(form);
  });

  it.each([1, 2, 3])('masque le base64 d une valeur inseree a un decalage de %i octets (Basic id:secret)', (n) => {
    const blob = Buffer.from(`${'i'.repeat(n)}:${SECRET}:fin`).toString('base64');
    const out = createRedactor([SECRET])(`Authorization: Basic ${blob}`);
    expect(out).toContain(REDACTED);
    // Au plus quelques caracteres de bord restent (bits melanges avec les octets voisins).
    const leftover = out.replace(`Authorization: Basic `, '').replace(REDACTED, '');
    expect(leftover.length).toBeLessThanOrEqual(16);
  });

  it('plusieurs valeurs, la plus longue d abord ; valeurs courtes ignorees ; liste vide = identite', () => {
    const red = createRedactor(['abcdef', 'abcdefghij', 'ab', '']);
    expect(red('abcdefghij abcdef ab')).toBe(`${REDACTED} ${REDACTED} ab`);
    expect(createRedactor([])('rien abc')).toBe('rien abc');
    expect(createRedactor(['abcd'], { minLength: 8 })('abcd')).toBe('abcd');
  });

  it('ne casse pas sur les caracteres speciaux d expression reguliere', () => {
    const v = '.*+?^${}()|[]\\';
    expect(createRedactor([v])(`a${v}b`)).toBe(`a${REDACTED}b`);
  });

  it('safeUrlForLog : origine seulement, jamais chemin, requete ni identifiants', () => {
    expect(safeUrlForLog('https://u:p@api.nokash.app:8443/a/b?key=v#f')).toBe('https://api.nokash.app:8443');
    expect(safeUrlForLog(new URL('https://api.nokash.app/x?y=1'))).toBe('https://api.nokash.app');
    expect(safeUrlForLog('pas une url ?key=secret')).toBe('[url invalide]');
  });
});
