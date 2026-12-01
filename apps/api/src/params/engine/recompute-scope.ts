import { canonicalJson } from '../../common/keys.service';
import { computeEntities, ENTITY_TYPES } from './entities';
import { objectKey } from './resolution';
import { PackDoc, ParamObject } from './types';

/** Object kinds read by the reminder engine (RemindersService.compute / recompute, entitlements of the channel plan). */
export const REMINDER_ENGINE_KINDS: readonly string[] = ['vaccination_protocol', 'disease', 'reminder_plan', 'plan'];

type EngineObject = { kind: string; code: string; json: string; content: string };

function engineObjects(doc: PackDoc | null): Map<string, EngineObject> {
  const out = new Map<string, EngineObject>();
  for (const o of doc?.objects ?? []) {
    if (!REMINDER_ENGINE_KINDS.includes(o.kind)) continue;
    const { override: _policies, ...content } = o;
    out.set(objectKey(o), { kind: o.kind, code: o.code, json: canonicalJson(o), content: canonicalJson(content) });
  }
  return out;
}

/** Diseases a protocol schedules (steps and recurrence). */
function diseasesOf(p: ParamObject): Set<string> {
  const steps = Array.isArray(p.steps) ? (p.steps as Array<{ disease?: unknown }>) : [];
  const recurring = p.recurring as { disease?: unknown } | undefined;
  return new Set([...steps.map((s) => s.disease), recurring?.disease].filter((d): d is string => typeof d === 'string'));
}

/**
 * Vaccination protocols whose open reminders must be recomputed when [after] replaces [before] (revues v8 M-2,
 * v9 N-1), looked up in the whole served stack [served] (every published pack, whatever its level, plus [after]):
 * - a protocol of the pack changed, was added or removed: that protocol;
 * - a disease changed (in ANY pack, e.g. global.core): every served protocol that schedules it;
 * - a reminder plan or a subscription plan changed: every served protocol;
 * - nothing else matters (phone block, message text...). Nothing served before: every object of [after] counts
 *   as changed. Sorted, unique.
 * An object whose only change is its `override` (policies) only changes what farm settings may do (Q-PAR-WF-06,
 * ADR-007): it counts only when some farm setting targets it ([farmTargets]: object keys present in at least one
 * `farm_settings.overrides`), so a policy change does not recompute every subject of the park.
 */
export function protocolsToRecompute(
  before: PackDoc | null,
  after: PackDoc,
  served: PackDoc[] = before ? [before, after] : [after],
  farmTargets: ReadonlySet<string> = new Set(),
): string[] {
  const a = engineObjects(after);
  const b = engineObjects(before);
  const keys = before ? [...new Set([...a.keys(), ...b.keys()])] : [...a.keys()];
  const policiesOnly = (k: string) => a.get(k)?.content === b.get(k)?.content;
  const changed = keys
    .filter((k) => a.get(k)?.json !== b.get(k)?.json && (!policiesOnly(k) || farmTargets.has(k)))
    .map((k) => (a.get(k) ?? b.get(k))!);
  const protocols = served.flatMap((d) => (d.objects ?? []).filter((o) => o.kind === 'vaccination_protocol'));
  const out = new Set<string>();
  for (const o of changed) {
    if (o.kind === 'vaccination_protocol') out.add(o.code);
    else if (o.kind === 'disease') protocols.filter((p) => diseasesOf(p).has(o.code)).forEach((p) => out.add(p.code));
    else protocols.forEach((p) => out.add(p.code));
  }
  // Effective entities (ENGINES.md §4.5, ADR-011): a type of this pack whose species changes (appearing or vanishing
  // included) -> the served protocols of the old and new species, and of the species other served filiere packs give
  // that type (the fallback a farm may switch to). An alias or validity_rule change alone recomputes nothing.
  const was = computeEntities(before ? [before] : [], null).entities;
  const now = computeEntities([after], null).entities;
  const species = new Set<string>();
  for (const type of ENTITY_TYPES) {
    if (was[type]?.species === now[type]?.species) continue;
    for (const e of [was[type], now[type]]) if (e) species.add(e.species);
    for (const d of served) {
      const other = d.pack !== after.pack && d.level === 'filiere' ? computeEntities([d], null).entities[type] : undefined;
      if (other) species.add(other.species);
    }
  }
  protocols.filter((p) => typeof p.species === 'string' && species.has(p.species)).forEach((p) => out.add(p.code));
  return [...out].sort();
}

/**
 * Scope when [after] replaces EVERY version of its pack served so far ([befores]: base and progressive rollouts,
 * revue v10 m-4): union of protocolsToRecompute over them; none served (first install) = protocolsToRecompute(null).
 */
export function protocolsToRecomputeFrom(befores: PackDoc[], after: PackDoc, served: PackDoc[], farmTargets: ReadonlySet<string> = new Set()): string[] {
  if (!befores.length) return protocolsToRecompute(null, after, served, farmTargets);
  return [...new Set(befores.flatMap((b) => protocolsToRecompute(b, after, served, farmTargets)))].sort();
}
