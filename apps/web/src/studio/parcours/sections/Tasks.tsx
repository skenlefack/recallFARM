/** C02 · Editeur · Taches : jour fixe, recurrence ou jour donne par un parametre ; fenetre, criticite, mesure, rappel. */
import { useState } from 'react';
import type { MeasureLink, MeasureType, TaskDoc } from '../../../api/parcours';
import { t } from '../../../lib/i18n';
import { labelOf } from '../model';
import { ListEditor, sourcesColumn } from '../ListEditor';
import { CheckField, NumField, SelectField, TextField } from '../parts';
import { useEditor } from '../useDraft';

type Trigger = 'day' | 'every' | 'param';
const triggerOf = (x: TaskDoc): Trigger => (x.every_days !== undefined ? 'every' : x.day_param !== undefined ? 'param' : 'day');
const MEASURES: MeasureType[] = ['aucune', 'nombre', 'decimal', 'booleen', 'texte', 'photo'];
const LINKS: MeasureLink[] = ['aucun', 'daily_log', 'health_event', 'weighing', 'stock_movement'];

const win = (w: TaskDoc['window']) => `${w && w.before_days > 0 ? `−${w.before_days}` : '0'} / ${w && w.after_days > 0 ? `+${w.after_days}` : '0'}`;

export function whenText(x: TaskDoc): string {
  if (x.every_days !== undefined) return `${t('parc.task.everyShort', { n: String(x.every_days), from: String(x.from_day ?? 0) })}${x.to_day !== undefined ? ` → J${x.to_day}` : ''}`;
  if (x.day_param !== undefined) return `${t('parc.task.paramDay', { param: x.day_param })}${x.day_param_offset ? ` ${x.day_param_offset > 0 ? '+' : '−'} ${Math.abs(x.day_param_offset)}` : ''}`;
  return `J${x.day ?? 0}`;
}

function measureText(x: TaskDoc): string {
  const m = x.measure;
  if (!m || m.type === 'aucune') return t('parc.task.measure.aucune');
  const b = m.min !== undefined || m.max !== undefined ? ` · ${m.min ?? ''}–${m.max ?? ''}` : '';
  return `${t(`parc.task.measure.${m.type}`)}${m.unit ? ` ${m.unit}` : ''}${b}${m.link && m.link !== 'aucun' ? ` · ${t(`parc.task.link.${m.link}`)}` : ''}`;
}

export default function Tasks() {
  const { doc, readOnly } = useEditor();
  const [phase, setPhase] = useState<string>('');
  const phases = doc.phases ?? [];
  const params = (doc.params ?? []).filter((p) => p.type === 'integer');

  const filterBar = (
    <div className="pc-filters" role="group" aria-label={t('parc.task.phase')}>
      {[{ v: '', l: t('parc.task.filter.all') }, ...phases.map((p) => ({ v: p.code, l: labelOf(doc, p.label_key) })), { v: '__none', l: t('parc.task.filter.none') }].map((o) => (
        <button key={o.v} type="button" className="pc-chip" aria-pressed={phase === o.v} onClick={() => setPhase(o.v)}>
          {o.l}
        </button>
      ))}
    </div>
  );

  return (
    <ListEditor<TaskDoc>
      id="sec-taches"
      listKey="tasks"
      issuePrefix="tasks"
      title={t('parc.task.title')}
      help={t('parc.task.help')}
      addLabel={t('parc.task.add')}
      emptyHelp={t('parc.task.empty')}
      newCodeBase="nouvelle_tache"
      nameOf={(x, d) => labelOf(d, x.label_key) || x.code}
      filterBar={filterBar}
      filter={(x) => (phase === '' ? true : phase === '__none' ? !x.phase : x.phase === phase)}
      fieldKeys={['day', 'window', 'measure']}
      makeNew={(d, code) => {
        const key = `tache.${code}`;
        return {
          item: { code, phase: phase && phase !== '__none' ? phase : undefined, day: 0, window: { before_days: 0, after_days: 0 }, category: 'autre', critical: false, reminder: { enabled: true, channel_class: 'app', farm_can_disable: true }, measure: { type: 'aucune' }, label_key: key, sources: d.sources?.[0] ? [d.sources[0].code] : [] } as TaskDoc,
          doc: { ...d, i18n: { ...(d.i18n ?? {}), fr: { ...(d.i18n?.fr ?? {}), [key]: t('parc.task.add') } } },
        };
      }}
      columns={[
        { header: t('parc.task.col.task'), cell: (x, d) => sourcesColumn<TaskDoc>(d).cell(x, d) },
        { header: t('parc.task.col.when'), cell: (x, d) => <><strong className="pc-mono">{whenText(x)}</strong><span className="pc-sub">{x.phase ? labelOf(d, d.phases?.find((p) => p.code === x.phase)?.label_key) || x.phase : t('parc.task.phase.none')}</span></> },
        { header: t('parc.task.col.window'), cell: (x) => <span className="pc-mono">{win(x.window)}</span> },
        { header: t('parc.task.col.critical'), cell: (x) => <span className={`pc-crit${x.critical ? ' pc-crit-on' : ''}`}>{x.critical ? t('parc.task.critical.yes') : t('parc.task.critical.no')}</span> },
        { header: t('parc.task.col.measure'), cell: (x) => measureText(x) },
        { header: t('parc.task.col.reminder'), cell: (x) => (x.reminder?.enabled ? (x.reminder.channel_class === 'externe' ? 'SMS' : 'App') : t('parc.task.reminder.off')) },
      ]}
      renderForm={(x, patch) => {
        const trig = triggerOf(x);
        const setTrigger = (v: Trigger) => {
          const base: Partial<TaskDoc> = { day: undefined, day_param: undefined, day_param_offset: undefined, every_days: undefined, from_day: undefined, to_day: undefined };
          patch(v === 'day' ? { ...base, day: 0 } : v === 'every' ? { ...base, every_days: 7, from_day: 0 } : { ...base, day_param: params[0]?.code ?? '' });
        };
        const w = x.window ?? { before_days: 0, after_days: 0 };
        const m = x.measure ?? { type: 'aucune' as MeasureType };
        const r = x.reminder ?? { enabled: false };
        return (
          <>
            <SelectField<Trigger> label={t('parc.task.trigger')} value={trig} disabled={readOnly} onChange={(v) => v && setTrigger(v)} options={[{ value: 'day', label: t('parc.task.trigger.day') }, { value: 'every', label: t('parc.task.trigger.every') }, { value: 'param', label: t('parc.task.trigger.param') }]} />
            {trig === 'day' && <NumField label={t('parc.task.day')} integer min={-90} max={3649} value={x.day} disabled={readOnly} onChange={(v) => patch({ day: v ?? 0 })} />}
            {trig === 'param' && <NumField label={t('parc.task.dayParamOffset')} integer min={-3649} max={3649} value={x.day_param_offset} disabled={readOnly} onChange={(v) => patch({ day_param_offset: v })} />}
            {trig === 'param' && <SelectField label={t('parc.task.dayParam')} value={x.day_param ?? ''} disabled={readOnly} onChange={(v) => patch({ day_param: v })} options={[{ value: '', label: '—' }, ...params.map((p) => ({ value: p.code, label: p.code }))]} />}
            {trig === 'every' && (
              <>
                <NumField label={t('parc.task.every')} integer min={1} max={365} value={x.every_days} disabled={readOnly} onChange={(v) => patch({ every_days: v ?? 1 })} />
                <NumField label={t('parc.task.from')} integer min={-90} max={3649} value={x.from_day} disabled={readOnly} onChange={(v) => patch({ from_day: v })} />
                <NumField label={t('parc.task.to')} integer min={-90} max={3649} value={x.to_day} disabled={readOnly} onChange={(v) => patch({ to_day: v })} />
              </>
            )}
            <SelectField label={t('parc.task.phase')} value={x.phase ?? ''} disabled={readOnly} onChange={(v) => patch({ phase: v || undefined })} options={[{ value: '', label: t('parc.task.phase.none') }, ...(doc.phases ?? []).map((p) => ({ value: p.code, label: labelOf(doc, p.label_key) }))]} />
            <NumField label={t('parc.task.before')} integer min={0} max={365} value={w.before_days} disabled={readOnly} onChange={(v) => patch({ window: { ...w, before_days: v ?? 0 } })} />
            <NumField label={t('parc.task.after')} integer min={0} max={365} value={w.after_days} disabled={readOnly} onChange={(v) => patch({ window: { ...w, after_days: v ?? 0 } })} />
            <NumField label={t('parc.task.adjustBefore')} integer min={0} max={365} value={x.window_adjust?.before_max} disabled={readOnly} onChange={(v) => patch({ window_adjust: v === undefined && x.window_adjust?.after_max === undefined ? undefined : { before_max: v ?? 0, after_max: x.window_adjust?.after_max ?? 0 } })} />
            <NumField label={t('parc.task.adjustAfter')} integer min={0} max={365} value={x.window_adjust?.after_max} disabled={readOnly} onChange={(v) => patch({ window_adjust: v === undefined && x.window_adjust?.before_max === undefined ? undefined : { before_max: x.window_adjust?.before_max ?? 0, after_max: v ?? 0 } })} />
            {x.window_adjust && <p className="pc-hint">{t('parc.task.adjust', { n: String(Math.max(x.window_adjust.before_max, x.window_adjust.after_max)) })}</p>}
            <NumField label={t('parc.task.late')} integer min={0} max={365} value={x.late_limit_days} disabled={readOnly} onChange={(v) => patch({ late_limit_days: v })} />
            <SelectField<'oui' | 'non'> label={t('parc.task.critical')} value={x.critical ? 'oui' : 'non'} disabled={readOnly} onChange={(v) => patch({ critical: v === 'oui' })} options={[{ value: 'non', label: t('parc.task.critical.no') }, { value: 'oui', label: t('parc.task.critical.yes') }]} />
            <CheckField label={t('parc.task.sanitary')} checked={!!x.sanitary} disabled={readOnly} onChange={(v) => patch({ sanitary: v || undefined })} />
            <TextField label={t('parc.task.category')} mono value={x.category} maxLength={50} disabled={readOnly} onChange={(v) => patch({ category: v })} />
            <SelectField<MeasureType> label={t('parc.task.measure')} value={m.type} disabled={readOnly} onChange={(v) => v && patch({ measure: { ...m, type: v } })} options={MEASURES.map((k) => ({ value: k, label: t(`parc.task.measure.${k}`) }))} />
            {(m.type === 'nombre' || m.type === 'decimal') && (
              <>
                <TextField label={t('parc.task.unit')} value={m.unit ?? ''} maxLength={20} disabled={readOnly} onChange={(v) => patch({ measure: { ...m, unit: v || undefined } })} />
                <NumField label={t('parc.task.min')} value={m.min} integer={m.type === 'nombre'} disabled={readOnly} onChange={(v) => patch({ measure: { ...m, min: v } })} />
                <NumField label={t('parc.task.max')} value={m.max} integer={m.type === 'nombre'} disabled={readOnly} onChange={(v) => patch({ measure: { ...m, max: v } })} />
              </>
            )}
            {m.type !== 'aucune' && <SelectField<MeasureLink> label={t('parc.task.link')} value={m.link ?? 'aucun'} disabled={readOnly} onChange={(v) => v && patch({ measure: { ...m, link: v } })} options={LINKS.map((k) => ({ value: k, label: t(`parc.task.link.${k}`) }))} />}
            <CheckField label={t('parc.task.reminder.on')} checked={r.enabled} disabled={readOnly} onChange={(v) => patch({ reminder: { ...r, enabled: v } })} />
            {r.enabled && (
              <>
                <SelectField<'app' | 'externe'> label={t('parc.task.reminder.channel')} value={r.channel_class ?? 'app'} disabled={readOnly} onChange={(v) => v && patch({ reminder: { ...r, channel_class: v } })} options={[{ value: 'app', label: t('parc.task.reminder.app') }, { value: 'externe', label: t('parc.task.reminder.externe') }]} />
                <CheckField label={t('parc.task.reminder.farmCan')} checked={r.farm_can_disable !== false} disabled={readOnly} onChange={(v) => patch({ reminder: { ...r, farm_can_disable: v } })} />
              </>
            )}
          </>
        );
      }}
      below={<p className="pc-hint">{t('parc.ed.legend.closed')}</p>}
    />
  );
}
