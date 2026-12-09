import { parseCutoverAt } from '../../config';

export const PURGE_USAGE = 'usage : accounts:purge-decouverte [--go-live-at=<ISO 8601 UTC>] [--json]   (essai a blanc seulement)';

export type PurgeCommand = { kind: 'dry-run'; goLiveAt: Date; cutoverAt: Date | null; json: boolean } | { kind: 'refused'; message: string } | { kind: 'usage'; message: string };

/** What the command refuses in this wave (4 is the wave of the real run): never a silent fall back to the dry run. */
const REFUSED_FLAGS: Record<string, string> = {
  '--execute':
    "--execute refuse : l'effacement reel n'est pas livre (vague 4, BE-06) et exige l'accord ecrit du PO (--po-approval=<reference>) et une sauvegarde de moins de 24 h (--backup-label=<etiquette pgBackRest verifiee>). Rien n'a ete ecrit.",
  '--restore':
    "--restore refuse : le retour (reimport par compte depuis une instance a part) n'est pas livre (vague 4, QA-05-ROLLBACK, OPS-05). Rien n'a ete ecrit.",
  '--notice':
    "--notice refuse : la phase de preavis (envoi, creation de la passe et de ses items) est livree par BB-04 (b), vague 4. Rien n'a ete ecrit.",
  '--preavis':
    "--preavis refuse : la phase de preavis (envoi, creation de la passe et de ses items) est livree par BB-04 (b), vague 4. Rien n'a ete ecrit.",
};
/** Options that only make sense with the refused modes: refused with them, never ignored. */
const REFUSED_WITH_VALUE = ['--po-approval', '--backup-label', '--from-instance', '--run', '--account', '--operator'];

/** Reads the command line and the environment (TRIAL_GO_LIVE_AT, SIGNUP_CUTOVER_AT: ISO 8601 UTC strict, like SIGNUP_CUTOVER_AT of the API). */
export function parsePurgeArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): PurgeCommand {
  let goLive: string | undefined = env.TRIAL_GO_LIVE_AT;
  let json = false;
  for (const raw of argv) {
    const [flag, ...rest] = raw.split('=');
    if (REFUSED_FLAGS[flag]) return { kind: 'refused', message: REFUSED_FLAGS[flag] };
    if (REFUSED_WITH_VALUE.includes(flag)) {
      return { kind: 'refused', message: `${flag} n'a de sens qu'avec --execute ou --restore, refuses dans cette vague (vague 4) : essai a blanc seulement. Rien n'a ete ecrit.` };
    }
    if (flag === '--json') json = true;
    else if (flag === '--go-live-at') goLive = rest.join('=');
    else return { kind: 'usage', message: `option inconnue : ${flag}\n${PURGE_USAGE}` };
  }
  const goLiveAt = parseCutoverAt(goLive);
  if (!goLiveAt) {
    return { kind: 'usage', message: `TRIAL_GO_LIVE_AT (ou --go-live-at) obligatoire, ISO 8601 UTC strict (ex. 2026-12-15T08:00:00Z) : c'est la date de mise en ligne de l'essai (I-CREATED)\n${PURGE_USAGE}` };
  }
  return { kind: 'dry-run', goLiveAt, cutoverAt: parseCutoverAt(env.SIGNUP_CUTOVER_AT), json };
}
