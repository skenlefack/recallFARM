// Oracle de reference des regles R1-R9 d'ADR-017 (D2) pour un MODELE (modele + descripteur), sans dependance.
// Le schema JSON ne peut pas exprimer ces regles (ex. `${env:JWT_ACCESS_SECRET}` a la forme d'une reference valide) ;
// le validateur d'I-06 (apps/api/src/connectors/connector.validation.ts) doit refuser AU MOINS la meme chose.
// ATTENTION : ce n'est PAS la couverture du produit. Tant que ces cas ne sont pas rejoues contre le validateur reel
// (aggregator-validation.ts, branche feat/P1.2-integrations), R1-R9 ne sont verifies que sur cet oracle (voir README).
// Chaque violation : { rule: 'R1'.., code: 'PAY-AGG-*', path }. Les codes sont ceux du fragment 0.4.0 ; R2 (litteral
// a un chemin de secret) est rattache a PAY-AGG-LITERAL-SECRET, R5 et R8 a PAY-AGG-INVALID (hypothese de QA, a confirmer
// par integrations : seuls R1, R3, R4 et R9 ont un code explicite dans l'ADR et le fragment).

export const CODES = {
  R1: 'PAY-AGG-ENV-FORBIDDEN',
  R2: 'PAY-AGG-LITERAL-SECRET',
  R3: 'PAY-AGG-LITERAL-SECRET',
  R4: 'PAY-AGG-HOST',
  R5: 'PAY-AGG-INVALID',
  R6: 'PAY-AGG-ENV-FORBIDDEN',
  R7: 'PAY-AGG-INVALID',
  R8: 'PAY-AGG-INVALID',
  R9: 'PAY-AGG-SECRET-REF',
};

const REF = /\$\{(secret|env):([^}]*)\}/g;

/** Parcourt toutes les feuilles : [{ path:'a.b.0.c', value }] (tableaux : l'indice est un segment). */
export function leaves(node, path = []) {
  if (Array.isArray(node)) return node.flatMap((v, i) => leaves(v, [...path, String(i)]));
  if (node && typeof node === 'object') return Object.entries(node).flatMap(([k, v]) => leaves(v, [...path, k]));
  return [{ path: path.join('.'), segs: path, value: node }];
}

/** Motif de secret_paths : segments separes par '.', '*' = un segment quelconque. */
export function pathMatches(pattern, segs) {
  const p = pattern.split('.');
  return p.length === segs.length && p.every((s, i) => s === '*' || s === segs[i]);
}

export function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function envAllowed(name, model, config) {
  const declared = (model.fields ?? []).map((f) => f.env).filter(Boolean);
  if (declared.includes(name)) return true;
  return (config.envAllowlist ?? []).some((p) => (p.endsWith('*') ? name.startsWith(p.slice(0, -1)) : p === name));
}

/**
 * @param model  fichier modele (template, fields, secret_paths, descriptor)
 * @param config { allowedHosts: string[], envAllowlist: string[], importedEnv: string[] (noms de variables dont le
 *                 secret a ete importe, R6), secretValues: {nom: valeur} (R3) }
 */
export function checkModelRules(model, config = {}) {
  const out = [];
  const add = (rule, path, detail) => out.push({ rule, code: CODES[rule], path, detail });
  const d = model.descriptor;
  const all = leaves(d);
  const secretPaths = model.secret_paths ?? [];
  const onSecretPath = (segs) => secretPaths.some((p) => pathMatches(p, segs));

  for (const leaf of all) {
    if (typeof leaf.value !== 'string') continue;
    for (const m of leaf.value.matchAll(REF)) {
      const [, kind, name] = m;
      // R9 : une reference n'est admise qu'aux chemins secret_paths.
      if (!onSecretPath(leaf.segs)) add('R9', leaf.path, `${kind}:${name}`);
      if (kind === 'env') {
        // R1 : variable declaree par le modele ou couverte par la liste blanche de deploiement.
        if (!envAllowed(name, model, config)) add('R1', leaf.path, name);
        // R6 : apres import, seul ${secret:} est admis pour ce secret.
        if ((config.importedEnv ?? []).includes(name)) add('R6', leaf.path, name);
      }
    }
  }

  // R2 : chaque chemin de secret_paths present dans le descripteur porte une reference.
  for (const leaf of all) {
    if (!onSecretPath(leaf.segs) || typeof leaf.value !== 'string') continue;
    // Une valeur faite seulement de {{variables}} (ex. {{auth_code}}, produit par `pre` a l'execution) n'est pas un litteral.
    const runtimeOnly = /^(\{\{[a-z_.]+\}\})+$/i.test(leaf.value);
    if (!runtimeOnly && !/\$\{(secret|env):[^}]+\}/.test(leaf.value)) add('R2', leaf.path, 'litteral a un chemin de secret');
  }

  // R3 : une valeur de secret (>= 16 caracteres) n'apparait ni telle quelle, ni comme jeton du descripteur. Jetons : decoupes sur
  // les caracteres non alphanumeriques (le secret a ses - et _ coupes) ET sur les blancs et separateurs d'en-tete ou d'URL
  // (espace, virgule, point-virgule, deux-points, =, &, ?, /) en gardant intacts les - et _ (\« Bearer <secret> \»).
  for (const [name, secret] of Object.entries(config.secretValues ?? {})) {
    if (typeof secret !== 'string' || secret.length < 16) continue;
    for (const leaf of all) {
      if (typeof leaf.value !== 'string') continue;
      const stripped = leaf.value.replace(REF, ' ');
      const tokens = [...stripped.split(/[^A-Za-z0-9]+/), ...stripped.split(/[\s,;:=&?/]+/)].filter(Boolean);
      if (stripped === secret || leaf.value === secret || tokens.includes(secret)) add('R3', leaf.path, name);
    }
  }

  // R4 : toute URL en https vers un hote de PAYMENT_ALLOWED_HOSTS ; un chemin relatif herite de base_url.
  const allowed = (config.allowedHosts ?? []).map((h) => h.toLowerCase());
  for (const leaf of all) {
    if (typeof leaf.value !== 'string') continue;
    const key = leaf.segs[leaf.segs.length - 1];
    const urlLike = /^[a-z][a-z0-9+.-]*:\/\//i.test(leaf.value) || /^\/\//.test(leaf.value) || (['base_url', 'token_url'].includes(key));
    if (!urlLike) continue;
    const url = leaf.value.replace(REF, 'x');
    if (!/^https:\/\//i.test(url)) { add('R4', leaf.path, 'https obligatoire'); continue; }
    const host = hostOf(url);
    if (!host || !allowed.includes(host)) add('R4', leaf.path, `hote hors liste : ${host}`);
  }

  // R5 : tout chemin lu par un rappel est signe dans chaque variante.
  const wh = d.payment?.webhook;
  const ia = wh?.inbound_auth ?? d.inbound_auth;
  if (wh && ia?.type === 'hmac_fields') {
    const read = ['payment_id', 'ref', 'status', 'amount_minor', 'currency', 'fees_minor'].map((k) => wh[k]).filter(Boolean);
    for (const v of ia.variants) {
      for (const p of read) if (!v.fields.includes(p)) add('R5', `inbound_auth.variants.${v.name}`, `chemin lu non signe : ${p}`);
    }
  }

  // R7 : redirect_url suppose des redirect_hosts ; chaque hote est un nom d'hote nu.
  const usesRedirect = JSON.stringify(d).includes('"redirect_url"') || Object.values(d.payment?.methods ?? {}).some((m) => m.redirect);
  if (usesRedirect && !(d.redirect_hosts?.length > 0)) add('R7', 'redirect_hosts', 'redirect_url sans redirect_hosts');
  for (const h of d.redirect_hosts ?? []) if (!/^[a-z0-9.-]+$/.test(h)) add('R7', 'redirect_hosts', h);

  // R8 : failover true refuse, a toute profondeur.
  for (const leaf of all) if (leaf.segs[leaf.segs.length - 1] === 'failover' && leaf.value === true) add('R8', leaf.path, 'failover: true');

  return out;
}

/** R7 a l'execution (reference) : https et hote dans la liste. */
export function redirectAllowed(url, redirectHosts) {
  if (typeof url !== 'string' || !/^https:\/\//i.test(url)) return false;
  const h = hostOf(url);
  return h !== null && (redirectHosts ?? []).map((x) => x.toLowerCase()).includes(h);
}

/** X8 `normalize` (reference, description du schema). */
export function normalize(kind, value) {
  if (kind === 'ascii_alnum_space') {
    return value.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
  }
  if (kind === 'lower_trim') return value.trim().toLowerCase();
  return value;
}
