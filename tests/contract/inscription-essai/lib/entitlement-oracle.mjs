// Oracle de la regle « statut des droits » et « fenetre d'essai » (ADR-018 annexe A). Ecrit par l'architecte pour
// prouver la coherence des vecteurs packages/params/vectors/entitlements.json avec la regle ecrite. Ce n'est PAS le
// moteur du produit : apps/api (TypeScript) et apps/mobile (Dart) l'implementent a part et passent les memes vecteurs.

const INVALID = Symbol('invalid');
/** null -> null ; instant illisible -> INVALID ; sinon millisecondes. */
const ms = (iso) => {
  if (iso == null) return null;
  const t = typeof iso === 'string' ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : INVALID;
};
const out = (t) => (t == null ? null : new Date(t).toISOString());

/** Etat d'un droit a l'instant now : { alive, phase, end (fin de la phase en cours), boundary (fin des droits, null = inconnue) }. */
function evaluate(g, now) {
  const exp = ms(g.expires_at);
  if (g.kind === 'essai') {
    // A1 : un essai n'a jamais de grace ; sans fin valide il est termine (fin inconnue).
    const boundary = exp === null || exp === INVALID ? null : exp;
    if (g.state !== 'en_cours' || boundary === null || now >= boundary) return { alive: false, boundary };
    return { alive: true, phase: 'essai', end: boundary };
  }
  // A2 : droit paye. Un instant illisible (expires_at ou grace_until) : termine, fin inconnue (jamais « sans echeance »).
  const grace = ms(g.grace_until);
  if (exp === INVALID || grace === INVALID) return { alive: false, boundary: null };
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
    return { status: best.phase, plan: best.g.plan, read_only: false, read_only_reason: null, ends_at: out(best.end), read_only_since: null, grant: best.i };
  }
  if (!ev.length) return { status: 'lecture_seule', plan: null, read_only: true, read_only_reason: 'aucun_droit', ends_at: null, read_only_since: null, grant: null };
  // A4 : fin connue la plus tardive (une fin inconnue passe apres), puis rang le plus haut, puis premier indice.
  const rankEnd = (b) => (b === null ? -Infinity : b);
  ev.sort((a, b) => (rankEnd(b.boundary) - rankEnd(a.boundary)) || (b.g.rank - a.g.rank) || (a.i - b.i));
  const last = ev[0];
  const since = last.boundary !== null && last.boundary <= t ? last.boundary : null;
  const reason = last.g.kind === 'essai' ? 'essai_termine' : 'abonnement_termine';
  return { status: 'lecture_seule', plan: last.g.plan, read_only: true, read_only_reason: reason, ends_at: null, read_only_since: out(since), grant: last.i };
}

/**
 * C1 a C4 (B-1, Q-ESSAI-07) : decision d'ecriture par cible, a partir du jeton compact { grants (reserve), account (indices),
 * farms [{ farm_id, grants (indices) }] } et de la politique du pack (allowed_actions).
 * C1 ferme presente dans le jeton : ses droits (proprietaire et organisation de la ferme).
 * C2 ferme absente : si le compte la possede (creee hors ligne) -> droits du compte ; sinon -> le serveur decide (scope serveur,
 *    statut inconnu, ecriture permise localement ; le serveur peut la retenir : held / 403).
 * C3 cible sans ferme : droits du compte.
 * C4 permis = pas en lecture seule, ou action dans allowed_actions.
 */
export function writeDecisions({ now, grants, account, farms, targets, allowed_actions }) {
  const pick = (idx) => idx.map((i) => grants[i]);
  return targets.map((t) => {
    let scope;
    let st;
    if (t.farm_id) {
      const f = farms.find((x) => x.farm_id === t.farm_id);
      if (f) { scope = 'ferme'; st = entitlementState({ now, grants: pick(f.grants) }); }
      else if (t.owned) { scope = 'compte'; st = entitlementState({ now, grants: pick(account) }); }
      else return { scope: 'serveur', status: null, plan: null, read_only: false, allowed: true };
    } else { scope = 'compte'; st = entitlementState({ now, grants: pick(account) }); }
    const allowed = !st.read_only || allowed_actions.includes(t.action);
    return { scope, status: st.status, plan: st.plan, read_only: st.read_only, allowed };
  });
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
