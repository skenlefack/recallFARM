/** Business-date helpers. Business dates are `YYYY-MM-DD` strings; arithmetic is done in UTC. */

const DAY_MS = 86_400_000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isDateString(v: unknown): v is string {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
}

/** Parses `YYYY-MM-DD` or an ISO timestamp into epoch ms (UTC midnight for plain dates). */
export function parseDateMs(v: string): number {
  if (DATE_RE.test(v)) return Date.parse(`${v}T00:00:00Z`);
  return Date.parse(v);
}

export function toDateString(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(date: string, n: number): string {
  return toDateString(parseDateMs(date.slice(0, 10)) + n * DAY_MS);
}

/** Whole days from d1 to d2 (truncated toward zero). */
export function daysBetween(d1: string, d2: string): number {
  const a = parseDateMs(d1);
  const b = parseDateMs(d2);
  const diff = (b - a) / DAY_MS;
  const r = Math.trunc(diff);
  return r === 0 ? 0 : r;
}

/** Form of a zone name, same pattern as packages/params/schemas/pack.schema.json (`timezone`). */
const ZONE_NAME = /^(UTC|[A-Z][A-Za-z_]+(\/[A-Za-z0-9_+-]+){1,2})$/;

/**
 * True when [tz] is an IANA zone name (or UTC) known to the runtime (ENGINES.md §6, revue R-SPEC-6 M1): the pattern of
 * the pack schema AND a zone Intl accepts. Offsets ("+01:00", read the other way round by PostgreSQL), lower-case names
 * ("africa/douala") and abbreviations ("EST", "CET") are refused. No equality with the name ICU resolves to: ICU maps
 * current names to older ones (Africa/Asmara, Asia/Kolkata, Europe/Kyiv, Etc/UTC), which must stay accepted.
 */
export function isTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !ZONE_NAME.test(tz)) return false;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false; // RangeError: unknown zone (the only error Intl raises here)
  }
}

/** Zone this module wrote into process.env.TZ (from the pack, or UTC), to tell it from a TZ given by the deployment. */
let applied: string | null = null;

/**
 * Deployment zone when TZ is not given (outside production, ENGINES.md §6): the `timezone` of the pack of
 * DEFAULT_COUNTRY, else UTC; set by ParamsService once the packs are read. It is written into process.env.TZ, so that
 * the local time of the process (fixed-time crons, start of day) follows the same zone (revue R-SPEC-6 m2).
 */
export function setDeploymentZoneFromPack(zone: string | null): void {
  applied = zone ?? 'UTC';
  process.env.TZ = applied;
}

/** TZ given by the deployment (environment), as opposed to the one written by setDeploymentZoneFromPack. */
export function configuredTz(): string | undefined {
  const tz = process.env.TZ;
  return tz && tz !== applied ? tz : undefined;
}

/**
 * Time zone of the deployment (ENGINES.md §6): TZ (mandatory in production, checked by config.ts), else the
 * `timezone` of the pack of DEFAULT_COUNTRY once read, else UTC. No zone is written in the code.
 */
export function deploymentZone(): string {
  return process.env.TZ || 'UTC';
}

/** Today's business date in the given IANA time zone (default: the deployment's, see deploymentZone). */
export function todayIn(tz = deploymentZone(), at: Date = new Date()): string {
  return dateIn(at, tz);
}

export function dateIn(at: Date, tz = deploymentZone()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  return parts;
}

/** Offset (ms) of [tz] from UTC at the instant [ms]. */
function zoneOffsetMs(ms: number, tz: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, x.value]),
  );
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - Math.floor(ms / 1000) * 1000;
}

/**
 * UTC instant of the start (00:00) of the business date [date] in [tz] (default: the deployment's), never the local
 * time of the process (revue R-SPEC-6 m2: start of day of the SMS cap).
 */
export function zoneStartUtc(date: string, tz = deploymentZone()): Date {
  const midnightUtc = parseDateMs(date);
  let t = midnightUtc - zoneOffsetMs(midnightUtc, tz);
  t = midnightUtc - zoneOffsetMs(t, tz); // second pass: offset at the instant itself (daylight saving change)
  return new Date(t);
}

/** Local "HH:MM" in the time zone. */
export function timeIn(at: Date, tz = deploymentZone()): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(at);
}

/** ISO week string (e.g. 2026-W44) of a business date. */
export function isoWeek(date: string): string {
  const d = new Date(parseDateMs(date));
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - day + 3); // Thursday of this week
  const year = d.getUTCFullYear();
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const week = 1 + Math.round(((d.getTime() - jan4.getTime()) / DAY_MS - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** Monday (YYYY-MM-DD) of an ISO week string. */
export function isoWeekMonday(week: string): string {
  const m = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!m) throw new Error('invalid week');
  const year = Number(m[1]);
  const w = Number(m[2]);
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Day = (jan4.getUTCDay() + 6) % 7;
  const monday = Date.UTC(year, 0, 4 - jan4Day) + (w - 1) * 7 * DAY_MS;
  return toDateString(monday);
}

export function mondayOf(date: string): string {
  const d = new Date(parseDateMs(date));
  const day = (d.getUTCDay() + 6) % 7;
  return addDays(date, -day);
}
