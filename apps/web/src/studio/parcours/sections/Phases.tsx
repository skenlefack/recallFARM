/** C03 · Phases (frise, duplication d'une phase avec ses taches). */
import type { ParcoursDocument, PhaseDoc } from '../../../api/parcours';
import { t } from '../../../lib/i18n';
import { duplicatePhase, labelOf, phaseProblems, uniqueCode, type PhaseProblem } from '../model';
import { ListEditor, sourcesColumn } from '../ListEditor';
import { NumField, TextField } from '../parts';
import { useEditor } from '../useDraft';

function Frise({ doc }: { doc: ParcoursDocument }) {
  const phases = [...(doc.phases ?? [])].sort((a, b) => a.from_day - b.from_day);
  if (phases.length === 0) return null;
  const lo = Math.min(...phases.map((p) => p.from_day));
  const hi = Math.max(...phases.map((p) => p.to_day)) + 1;
  const span = Math.max(1, hi - lo);
  const W = 1000;
  const list = phases.map((p) => `${labelOf(doc, p.label_key)} J${p.from_day}–J${p.to_day}`).join(', ');
  return (
    <svg className="pc-frise" viewBox={`0 0 ${W} 64`} role="img" aria-label={t('parc.phase.frise', { list })}>
      {phases.map((p, i) => {
        const x = ((p.from_day - lo) / span) * W;
        const w = Math.max(6, ((p.to_day + 1 - p.from_day) / span) * W - 4);
        return (
          <g key={p.code}>
            <rect x={x} y={8} width={w} height={30} rx={6} className={`pc-ph pc-ph-${i % 5}`} />
            <text x={x + 8} y={28} className="pc-ph-t">
              {labelOf(doc, p.label_key)}
            </text>
            <text x={x + 2} y={58} className="pc-ph-d">
              J{p.from_day}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

const problemText = (p: PhaseProblem): string => {
  switch (p.kind) {
    case 'reversed':
      return t('parc.phase.problem.reversed', { code: p.code, from: String(p.from), to: String(p.to) });
    case 'overlap':
      return t('parc.phase.problem.overlap', { a: p.a, b: p.b });
    case 'gap':
      return t('parc.phase.problem.gap', { a: p.a, b: p.b, from: String(p.from), to: String(p.to) });
    case 'start':
      return t('parc.phase.problem.start', { code: p.code, from: String(p.from), expected: String(p.expected) });
  }
};

export default function Phases() {
  const { doc, readOnly, update } = useEditor();
  const problems = phaseProblems(doc.phases ?? [], doc.lead_days);
  const first = (doc.phases ?? [])[0];
  return (
    <>
      <Frise doc={doc} />
      <ListEditor<PhaseDoc>
        id="sec-phases"
        listKey="phases"
        issuePrefix="phases"
        title={t('parc.phase.title')}
        addLabel={t('parc.phase.add')}
        emptyHelp={t('parc.phase.empty')}
        newCodeBase="nouvelle_phase"
        minItems={1}
        nameOf={(x, d) => labelOf(d, x.label_key) || x.code}
        fieldKeys={['from_day', 'to_day']}
        makeNew={(d, code) => {
          const key = `phase.${code}`;
          const last = [...(d.phases ?? [])].sort((a, b) => b.to_day - a.to_day)[0];
          const from = last ? last.to_day + 1 : 0;
          return {
            item: { code, from_day: from, to_day: from, label_key: key, sources: d.sources?.[0] ? [d.sources[0].code] : [] } as PhaseDoc,
            doc: { ...d, i18n: { ...(d.i18n ?? {}), fr: { ...(d.i18n?.fr ?? {}), [key]: t('parc.phase.add') } } },
          };
        }}
        duplicate={(d, i) => duplicatePhase(d, (d.phases ?? [])[i].code)}
        columns={[
          { header: t('parc.phase.col.phase'), cell: (x, d) => <span className="pc-sub">{sourcesColumn<PhaseDoc>(d).cell(x, d)}</span> },
          { header: t('parc.phase.col.days'), cell: (x) => <span className="pc-mono">{`J${x.from_day} → J${x.to_day}`}</span> },
          { header: t('parc.phase.col.goal'), cell: (x, d) => (x.goal_key ? labelOf(d, x.goal_key) : '—') },
          { header: t('parc.phase.col.tasks'), cell: (x, d) => (d.tasks ?? []).filter((k) => k.phase === x.code).length },
        ]}
        renderForm={(x, patch) => (
          <>
            <NumField label={t('parc.phase.from')} integer min={-90} max={3649} value={x.from_day} disabled={readOnly} onChange={(v) => patch({ from_day: v ?? 0 })} />
            <NumField label={t('parc.phase.to')} integer min={-90} max={3649} value={x.to_day} disabled={readOnly} onChange={(v) => patch({ to_day: v ?? 0 })} />
            <TextField
              label={t('parc.phase.goal')}
              wide
              value={x.goal_key ? labelOf(doc, x.goal_key) : ''}
              disabled={readOnly}
              onChange={(v) =>
                update((d) => {
                  const key = x.goal_key ?? `${x.label_key}.but`;
                  const withKey = { ...d, phases: (d.phases ?? []).map((p) => (p.code === x.code ? { ...p, goal_key: key } : p)) };
                  return { ...withKey, i18n: { ...(withKey.i18n ?? {}), fr: { ...(withKey.i18n?.fr ?? {}), [key]: v } } };
                })
              }
            />
          </>
        )}
        below={
          <div className="pc-aside-block">
            <h3>{t('parc.phase.checks')}</h3>
            {problems.length === 0 ? (
              <p className="pc-ok">{t('parc.phase.contiguous')}</p>
            ) : (
              <ul className="pc-err-list" role="alert">
                {problems.map((p) => (
                  <li key={JSON.stringify(p)}>{problemText(p)}</li>
                ))}
              </ul>
            )}
            {first && <p className="pc-hint">{t('parc.phase.dup.help', { example: uniqueCode((doc.phases ?? []).map((p) => p.code), first.code) })}</p>}
          </div>
        }
      />
    </>
  );
}
