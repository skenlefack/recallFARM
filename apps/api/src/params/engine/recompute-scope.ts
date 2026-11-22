import { canonicalJson } from '../../common/keys.service';
import { objectKey } from './resolution';
import { PackDoc } from './types';

/** Object kinds read by the reminder engine (RemindersService.compute / recompute, entitlements of the channel plan). */
export const REMINDER_ENGINE_KINDS: readonly string[] = ['vaccination_protocol', 'disease', 'reminder_plan', 'plan'];

function engineObjects(doc: PackDoc | null): Map<string, { kind: string; code: string; json: string }> {
  const out = new Map<string, { kind: string; code: string; json: string }>();
  for (const o of doc?.objects ?? []) {
    if (REMINDER_ENGINE_KINDS.includes(o.kind)) out.set(objectKey(o), { kind: o.kind, code: o.code, json: canonicalJson(o) });
  }
  return out;
}

const protocolCodes = (objects: Map<string, { kind: string; code: string }>) =>
  [...objects.values()].filter((o) => o.kind === 'vaccination_protocol').map((o) => o.code);

/**
 * Vaccination protocols whose open reminders must be recomputed when [after] replaces [before] (revue v8 M-2):
 * the protocols whose content changed (added or removed included); every protocol of both versions when another
 * object read by the reminder engine changed (disease, reminder plan, subscription plan); none otherwise (a
 * phone block, a message text...). Nothing served before: every protocol of [after]. Sorted, unique.
 */
export function protocolsToRecompute(before: PackDoc | null, after: PackDoc): string[] {
  const a = engineObjects(after);
  if (!before) return [...new Set(protocolCodes(a))].sort();
  const b = engineObjects(before);
  const changed = [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k)?.json !== b.get(k)?.json).map((k) => (a.get(k) ?? b.get(k))!);
  const codes = changed.some((o) => o.kind !== 'vaccination_protocol')
    ? [...protocolCodes(a), ...protocolCodes(b)]
    : changed.map((o) => o.code);
  return [...new Set(codes)].sort();
}
