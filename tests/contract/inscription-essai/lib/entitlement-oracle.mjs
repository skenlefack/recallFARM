// Oracle de la regle « statut des droits » et « fenetre d'essai » (ADR-018 annexe A). Ecrit par l'architecte pour
// prouver la coherence des vecteurs packages/params/vectors/entitlements.json avec la regle ecrite. Ce n'est PAS le
// moteur du produit : apps/api (TypeScript) et apps/mobile (Dart) l'implementent a part et passent les memes vecteurs.

const ms = (iso) => (iso == null ? null : Date.parse(iso));
const out = (t) => (t == null ? null : new Date(t).toISOString());

/** Etat d'un droit a l'instant now : { alive, phase, end (fin de la phase en cours), boundary (fin des droits) }. */
function evaluate(g, now) {
  const exp = ms(g.expires_at);
  if (g.kind === 'essai') {
    // A1 : un essai n'a jamais de grace ; sans fin valide il est termine (fin inconnue).
    const boundary = Number.isFinite(exp) ? exp : null;
    if (g.state !== 'en_cours' || boundary === null || now >= boundary) return { alive: false, boundary };
    return { alive: true, phase: 'essai', end: boundary };
  }
  // A2 : droit paye.
  const grace = ms(g.grace_until);
  const boundary = grace ?? exp ?? null;
  if (g.state !== 'en_cours') return { alive: false, boundary };
  if (exp === null || now < exp) return { alive: true, phase: 'actif', end: exp };
  if (grace !== null && now < grace) return { alive: true, phase: 'grace', end: grace };
  return { alive: false, boundary };
}

const later = (a, b) => (a === null && b === null ? 0 : a === null ? 1 : b === null ? -1 : Math.sign(a - b)); // null = sans fin

/** A3 a A5. */
export function entitlementState({ now, grants }) {
  const t = Date.parse(now);
  const ev = grants.map((g, i) => ({ g, i, ...evaluate(g, t) }));
  const alive = ev.filter((e) => e.alive);
  if (alive.length) {
    alive.sort((a, b) =>
      (b.g.rank - a.g.rank)
      || ((a.g.kind === 'paye' ? 0 : 1) - (b.g.kind === 'paye' ? 0 : 1))
      || ((a.phase === 'grace' ? 1 : 0) - (b.phase === 'grace' ? 1 : 0))
      || later(b.end, a.end)
      || (a.i - b.i));
    const best = alive[0];
    return { status: best.phase, plan: best.g.plan, read_only: false, ends_at: out(best.end), read_only_since: null, grant: best.i };
  }
  if (!ev.length) return { status: 'lecture_seule', plan: null, read_only: true, ends_at: null, read_only_since: null, grant: null };
  // A4 : fin connue la plus tardive (une fin inconnue passe apres), puis rang le plus haut, puis premier indice.
  const rankEnd = (b) => (b === null ? -Infinity : b);
  ev.sort((a, b) => (rankEnd(b.boundary) - rankEnd(a.boundary)) || (b.g.rank - a.g.rank) || (a.i - b.i));
  const last = ev[0];
  const since = last.boundary !== null && last.boundary <= t ? last.boundary : null;
  return { status: 'lecture_seule', plan: last.g.plan, read_only: true, ends_at: null, read_only_since: out(since), grant: last.i };
}

/** Parties locales d'un instant dans un fuseau IANA. */
function localParts(t, tz) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, min: +p.minute, s: +p.second };
}

/** Premier instant dont l'heure locale est >= 00:00 du jour (y, m, d) dans tz (B3 : saut d'heure a minuit -> instant suivant). */
function localMidnight(y, m, d, tz) {
  const wall = Date.UTC(y, m - 1, d);
  let t = wall;
  for (let k = 0; k < 3; k += 1) {
    const p = localParts(t, tz);
    const offset = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - t;
    t = wall - offset;
  }
  // Ajustement par pas de 15 min si le minuit local n'existe pas (saut).
  for (let k = 0; k < 8; k += 1) {
    const p = localParts(t, tz);
    if (Date.UTC(p.y, p.m - 1, p.d) >= wall) return t;
    t += 15 * 60_000;
  }
  return t;
}

/** B1 a B4 : fenetre d'essai calculee par le serveur seulement (Dart n'a pas de base IANA, Q-PAR-SPEC-04). */
export function trialWindow({ started_at, duration_days, timezone }) {
  if (!Number.isInteger(duration_days) || duration_days < 1 || duration_days > 30) return { error: 'invalid_duration' };
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone });
  } catch {
    return { error: 'invalid_timezone' };
  }
  const p = localParts(Date.parse(started_at), timezone);
  const last = new Date(Date.UTC(p.y, p.m - 1, p.d + duration_days));
  const next = new Date(Date.UTC(p.y, p.m - 1, p.d + duration_days + 1));
  const lastDay = last.toISOString().slice(0, 10);
  const expires = localMidnight(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), timezone);
  return { last_day: lastDay, expires_at: new Date(expires).toISOString() };
}
