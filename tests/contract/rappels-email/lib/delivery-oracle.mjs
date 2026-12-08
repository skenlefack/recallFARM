// Oracle de la regle 6 revisee (packages/params/ENGINES.md §2, D-14), ecrit par l'architecte depuis le texte de la regle.
// Il prouve que les vecteurs `delivery_plan` et `notification_plan` sont coherents avec la regle, PAS que les moteurs TS et Dart
// la respectent (job `parity`, MP-EM-01).
const KNOWN = ['app', 'email', 'sms', 'whatsapp'];
const EXTERNAL = ['email', 'sms', 'whatsapp'];

function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const uniq = (xs) => xs.filter((x, i) => xs.indexOf(x) === i);

/** opts.emailNeedsProof = false : contre-epreuve (e-mail permis sans adresse verifiee). */
export function notificationPlan(plan, dueDate, entitlements = [], contact, opts = {}) {
  const ent = new Set(entitlements);
  const all = ent.has('*');
  const emailProof = opts.emailNeedsProof ?? true;
  const allowed = (c) => c === 'app'
    || (c === 'email' && (!emailProof || contact?.email_verified === true))
    || (c === 'sms' && (all || ent.has('rappels_sms')))
    || (c === 'whatsapp' && (all || ent.has('rappels_whatsapp')));
  const offsets = uniq((Array.isArray(plan.offsets_days) ? plan.offsets_days : []).filter((o) => Number.isInteger(o))).sort((a, b) => a - b);
  const prio = Array.isArray(plan.channel_priority) ? uniq(plan.channel_priority.filter((c) => EXTERNAL.includes(c))) : [];
  return offsets.map((offset) => {
    const raw = plan.channels?.[String(offset)];
    const declared = uniq((Array.isArray(raw) ? raw : ['app']).filter((c) => KNOWN.includes(c)));
    const ok = declared.filter(allowed);
    const out = { offset, send_date: addDays(dueDate, offset) };
    if (!prio.length) {
      out.channels = ['app', ...ok.filter((c) => c !== 'app')];
      return out;
    }
    const chain = ok.filter((c) => prio.includes(c)).sort((a, b) => prio.indexOf(a) - prio.indexOf(b));
    const always = ok.filter((c) => c !== 'app' && !prio.includes(c));
    out.channels = ['app', ...always, ...chain.slice(0, 1)];
    if (chain.length > 1) out.fallback = chain.slice(1);
    return out;
  });
}
