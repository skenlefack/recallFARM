/**
 * I-08a (ADR-017, Q-PAY-16 b, e, j) : capture des reponses reelles de NOKASH en mode integration,
 * SANS AUCUN MOUVEMENT D'ARGENT (aucun payin, aucun payout).
 *
 * Appels faits (URL exactes du guide NOKASH API Integration v6, 11-2026, et de la collection Postman v6) :
 *   1. GET  /transaction-options/payin?country=CM                     (guide §4, p. 8)
 *   2. GET  /trans/api-payout-request/options/payout?country=CM       (guide §4, p. 8-9)
 *   3. POST /trans/611/status-request  (formulaire, identifiant inconnu) (guide §7, p. 15)
 *   4. POST /trans/611/status-request?i_space_key=&transaction_id=     (query, identifiant inconnu)
 *   5. POST /trans/auth?i_space_key=   (code d'auth du solde, i_space_key seul) (guide §9, p. 18)
 *   6. POST /trans/301/get-balance?i_space_key=  + en-tete auth-code   (guide §9, p. 18)
 * Six appels au plus. Arret au premier 403 inattendu (le 403 JSON "Unauthorized" du statut sur un identifiant
 * inconnu est attendu, guide §7 p. 15), a toute redirection et a toute erreur reseau (blocage possible).
 *
 * Les cles sont lues a l'execution dans le fichier passe par --env (ou NOKASH_CAPTURE_ENV_FILE) ; elles ne sont
 * jamais affichees ni ecrites : URL, en-tetes, corps et messages sont masques (valeur, encodages, casse) et
 * chaque fixture est controlee avant ecriture. Les montants du solde sont remplaces par des valeurs fictives.
 *
 * Usage (depuis apps/api) :
 *   node -r ts-node/register/transpile-only scripts/nokash-capture.ts --env ../../infra/providers/connectors.env [--out test/fixtures/nokash] [--dry-run] [--only id1,id2]
 * --only refait seulement les appels cites (le solde suit toujours l'auth).
 * --index-only reecrit index.json depuis les fixtures presentes, sans cle ni appel reseau.
 * L'index est TOUJOURS reconstruit depuis les fixtures sur disque (un seul format : buildFixtureIndex).
 */
import { randomBytes } from 'crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { anonymiseAmounts, buildFixtureIndex, leaksSecret, maskOpaqueValues, NamedSecret, redactor } from '../src/connectors/capture-redact';

const BASE = 'https://api.nokash.app/lapas-on-trans';
const NAMES = { nk_integration: 'NOKASH_INTEGRATION_HEADER', i_space_key: 'NOKASH_I_SPACE_KEY', app_space_key: 'NOKASH_APP_SPACE_KEY' } as const;
const MAX_CALLS = 6;

interface Args {
  /** Absent only with --index-only. */
  env?: string;
  indexOnly: boolean;
  out: string;
  dryRun: boolean;
  /** Ids of the calls to make again (e.g. 03-statut-formulaire-inconnu); empty = all. */
  only: string[];
}

function parseArgs(argv: string[]): Args {
  const get = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const indexOnly = argv.includes('--index-only');
  const env = get('--env') ?? process.env.NOKASH_CAPTURE_ENV_FILE;
  if (!env && !indexOnly) throw new Error('chemin du fichier de cles absent : --env <fichier> ou NOKASH_CAPTURE_ENV_FILE');
  const only = (get('--only') ?? '').split(',').filter(Boolean);
  return { env: env ? resolve(env) : undefined, indexOnly, out: resolve(get('--out') ?? 'test/fixtures/nokash'), dryRun: argv.includes('--dry-run'), only };
}

/** Reads only the three NOKASH_* names of an env file; never returns or prints anything else. */
function readKeys(file: string): Record<keyof typeof NAMES, string> {
  const wanted = new Set<string>(Object.values(NAMES));
  const found = new Map<string, string>();
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || !wanted.has(m[1])) continue;
    found.set(m[1], m[2].replace(/^(['"])(.*)\1$/, '$2').trim());
  }
  const out = {} as Record<keyof typeof NAMES, string>;
  for (const [k, envName] of Object.entries(NAMES) as Array<[keyof typeof NAMES, string]>) {
    const v = found.get(envName);
    if (!v) throw new Error(`${envName} absent ou vide dans le fichier de cles`);
    out[k] = v;
  }
  return out;
}

interface Call {
  id: string;
  title: string;
  doc: string;
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  form?: Record<string, string>;
  /** A 403 is expected for this call when its body is JSON with message "Unauthorized". */
  expect403Json?: boolean;
}

interface Captured {
  http_status: number;
  content_type: string | null;
  text: string;
  json: unknown;
}

async function send(c: Call): Promise<Captured> {
  const headers: Record<string, string> = { accept: 'application/json', ...c.headers };
  let body: string | undefined;
  if (c.form) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(c.form).toString();
  }
  const res = await fetch(c.url, { method: c.method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null; // Plain text answer (e.g. the edge refusal "Unauthorized"): kept as text.
  }
  return { http_status: res.status, content_type: res.headers.get('content-type'), text, json };
}

function envelope(json: unknown): { status?: unknown; message?: unknown; data_type: string } {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { data_type: 'pas une enveloppe' };
  const o = json as Record<string, unknown>;
  const d = o.data;
  const data_type = d === null ? 'null' : Array.isArray(d) ? 'tableau' : typeof d === 'object' ? 'objet' : d === undefined ? 'absent' : typeof d;
  return { status: o.status, message: o.message, data_type };
}

/** Rebuilds index.json from the fixtures on disk (single source, single format); checked for secrets before writing. */
function writeIndex(out: string, callsLastRun: number, secrets: NamedSecret[]): void {
  const fixtures = readdirSync(out)
    .filter((f) => /^\d{2}-[a-z0-9-]+\.json$/.test(f))
    .map((f) => ({ id: f.replace(/\.json$/, ''), fixture: JSON.parse(readFileSync(join(out, f), 'utf8')) as unknown }));
  const text = `${JSON.stringify(buildFixtureIndex(fixtures, callsLastRun), null, 2)}\n`;
  if (leaksSecret(text, secrets)) throw new Error('index : une valeur secrete subsiste');
  writeFileSync(join(out, 'index.json'), text);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.indexOnly) {
    writeIndex(args.out, 0, []);
    console.log(`[index] index.json reconstruit depuis les fixtures de ${args.out} (aucun appel)`);
    return;
  }
  const keys = readKeys(args.env!);
  const unknownId = `rfcapture${randomBytes(12).toString('hex')}`;
  const secrets: NamedSecret[] = (Object.keys(NAMES) as Array<keyof typeof NAMES>).map((name) => ({ name, value: keys[name] }));
  let redact = redactor(secrets);
  const nk = { 'X-NK-Integration': keys.nk_integration };
  const q = (o: Record<string, string>) => new URLSearchParams(o).toString();

  const calls: Call[] = [
    { id: '01-options-payin', title: 'Options payin (CM)', doc: 'Guide v6 §4 p. 8 ; Postman 7', method: 'GET', url: `${BASE}/transaction-options/payin?country=CM`, headers: nk },
    { id: '02-options-payout', title: 'Options payout (CM)', doc: 'Guide v6 §4 p. 8-9 ; Postman 8', method: 'GET', url: `${BASE}/trans/api-payout-request/options/payout?country=CM`, headers: nk },
    {
      id: '03-statut-formulaire-inconnu',
      title: 'Check Status 611 en formulaire, identifiant inconnu',
      doc: 'Guide v6 §7 p. 15 (« query parameters or as a form ») ; I_CARD v2 §V',
      method: 'POST',
      url: `${BASE}/trans/611/status-request`,
      headers: nk,
      form: { i_space_key: keys.i_space_key, transaction_id: unknownId },
      expect403Json: true,
    },
    {
      id: '04-statut-query-inconnu',
      title: 'Check Status 611 en query, identifiant inconnu',
      doc: 'Guide v6 §7 p. 15 ; Postman 4',
      method: 'POST',
      url: `${BASE}/trans/611/status-request?${q({ i_space_key: keys.i_space_key, transaction_id: unknownId })}`,
      headers: nk,
      expect403Json: true,
    },
    { id: '05-auth-solde', title: "Code d'auth du solde (i_space_key seul)", doc: 'Guide v6 §9 p. 18 et §6 p. 13 ; Postman 5', method: 'POST', url: `${BASE}/trans/auth?${q({ i_space_key: keys.i_space_key })}`, headers: nk },
  ];
  const balanceCall = (authCode: string): Call => ({
    id: '06-solde',
    title: 'Solde',
    doc: 'Guide v6 §9 p. 18 ; Postman 6',
    method: 'POST',
    url: `${BASE}/trans/301/get-balance?${q({ i_space_key: keys.i_space_key })}`,
    headers: { 'auth-code': authCode, ...nk },
  });

  if (args.dryRun) {
    for (const c of [...calls, balanceCall('<code_auth>')]) console.log(`[plan] ${c.id} ${c.method} ${redact(c.url)}${c.form ? ` formulaire ${redact(q(c.form))}` : ''}`);
    console.log(`[plan] ${calls.length + 1} appels au plus ; aucune requete envoyee (--dry-run)`);
    return;
  }

  mkdirSync(args.out, { recursive: true });
  let sent = 0;
  const queue = args.only.length ? calls.filter((c) => args.only.includes(c.id)) : [...calls];
  if (!queue.length) throw new Error('--only : aucun appel connu');
  while (queue.length) {
    const c = queue.shift()!;
    if (sent >= MAX_CALLS) throw new Error('plafond d appels atteint');
    sent++;
    let r: Captured;
    try {
      r = await send(c);
    } catch (e) {
      const cause = e instanceof Error ? `${e.message}${e.cause instanceof Error ? ` (${e.cause.message})` : ''}` : String(e);
      console.log(`[arret] ${c.id} : erreur reseau ou delai depasse, blocage possible : ${redact(cause)}`);
      break;
    }
    const env = envelope(r.json);
    const isJsonUnauthorized = r.json !== null && /unauthori[sz]ed/i.test(String(env.message ?? ''));
    let authCode: string | undefined;
    if (c.id === '05-auth-solde' && env.status === 'LOGIN_SUCCESS' && typeof (r.json as Record<string, unknown>).data === 'string') {
      authCode = (r.json as Record<string, string>).data;
      secrets.push({ name: 'code_auth', value: authCode });
      redact = redactor(secrets);
    }

    let body: unknown = r.json !== null ? JSON.parse(redact(JSON.stringify(r.json))) : redact(r.text);
    body = maskOpaqueValues(body, [unknownId]);
    if (c.id === '06-solde' && body && typeof body === 'object' && 'data' in (body as Record<string, unknown>))
      body = { ...(body as Record<string, unknown>), data: anonymiseAmounts((body as Record<string, unknown>).data) };

    const fixture = {
      _note:
        'Reponse reelle NOKASH (mode integration), capturee par scripts/nokash-capture.ts (I-08a). Cles remplacees par <nom>, jetons opaques par <jeton:longueur>' +
        (c.id === '06-solde' ? ', montants du solde remplaces par la valeur FICTIVE 4200 et textes libres par <anonymise>.' : '.'),
      captured_at: new Date().toISOString(),
      doc: c.doc,
      request: {
        method: c.method,
        url: redact(c.url),
        headers: Object.fromEntries(Object.keys(c.headers).map((h) => [h, `<${h.toLowerCase() === 'auth-code' ? 'code_auth' : 'nk_integration'}>`])),
        form: c.form ? redact(q(c.form)) : undefined,
      },
      response: { http_status: r.http_status, content_type: r.content_type, body },
    };
    const text = `${JSON.stringify(fixture, null, 2)}\n`;
    if (leaksSecret(text, secrets)) throw new Error(`fixture ${c.id} : une valeur secrete subsiste, rien n'est ecrit`);
    writeFileSync(join(args.out, `${c.id}.json`), text);
    console.log(`[capture] ${c.id} ${c.method} ${redact(c.url)} -> HTTP ${r.http_status} status=${String(env.status ?? '-')} data=${env.data_type}`);

    if (r.http_status >= 300 && r.http_status < 400) {
      console.log(`[arret] ${c.id} : redirection non suivie`);
      break;
    }
    if (r.http_status === 403 && !(c.expect403Json && isJsonUnauthorized)) {
      console.log(`[arret] ${c.id} : 403 inattendu (${r.json === null ? 'texte brut : en-tete ou route refuses par la bordure' : 'JSON'})`);
      break;
    }
    if (c.id === '05-auth-solde') {
      if (authCode) queue.push(balanceCall(authCode));
      else console.log('[info] pas de LOGIN_SUCCESS : solde non demande');
    }
  }
  writeIndex(args.out, sent, secrets);
  console.log(`[fin] ${sent} appel(s) envoye(s) ; fixtures dans ${args.out}`);
}

main().catch((e: unknown) => {
  // Messages are ours (no key inside): the keys never reach an Error text.
  console.error(`[erreur] ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
