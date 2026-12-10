/** C04 · Normes, seuils d'alerte (courbe par age, gravite, action proposee), objectifs (KPI, tolerance, lien a la mesure de l'apport). */
import { useState } from 'react';
import type { AlertDoc, CurvePoint, KpiDoc } from '../../../api/parcours';
import { t } from '../../../lib/i18n';
import { num } from '../../../lib/format';
import { labelOf } from '../model';
import { ListEditor, sourcesColumn } from '../ListEditor';
import { CheckField, NumField, SelectField, TextField } from '../parts';
import { useEditor } from '../useDraft';

export function Norms() {
  return (
    <section className="pc-section" aria-labelledby="sec-normes">
      <div className="pc-sec-head">
        <h2 id="sec-normes">{t('parc.norms.title')}</h2>
      </div>
      <p className="pc-notice" role="status">
        {t('parc.norms.pending')}
      </p>
    </section>
  );
}

/** Saisie numerique qui garde le texte tape (vide autorise) et ne remonte qu'un nombre valide. */
function CurveInput({ label, value, integer, disabled, onCommit }: { label: string; value: number; integer?: boolean; disabled: boolean; onCommit: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    if (Number(text) !== value) setText(String(value));
  }
  return (
    <input
      type="number"
      step={integer ? 1 : 'any'}
      aria-label={label}
      value={text}
      disabled={disabled}
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value !== '' && Number.isFinite(n) && (!integer || Number.isInteger(n))) onCommit(n);
      }}
    />
  );
}

function CurveEditor({ points, onChange, disabled, name }: { points: CurvePoint[]; onChange: (p: CurvePoint[]) => void; disabled: boolean; name: string }) {
  const set = (i: number, part: Partial<CurvePoint>) => onChange(points.map((p, k) => (k === i ? { ...p, ...part } : p)));
  return (
    <fieldset className="pc-fs pc-wide">
      <legend>{name}</legend>
      <table className="pc-mini">
        <thead>
          <tr>
            <th scope="col">{t('parc.alert.point.day')}</th>
            <th scope="col">{t('parc.alert.point.value')}</th>
            <th scope="col">
              <span className="sr-only">{t('parc.task.col.actions')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {points.map((p, i) => (
            <tr key={i}>
              <td>
                <CurveInput integer label={`${t('parc.alert.point.day')} ${i + 1}`} value={p.day} disabled={disabled} onCommit={(n) => set(i, { day: n })} />
              </td>
              <td>
                <CurveInput label={`${t('parc.alert.point.value')} ${i + 1}`} value={p.value} disabled={disabled} onCommit={(n) => set(i, { value: n })} />
              </td>
              <td>
                <button type="button" className="pc-ib pc-ib-del" disabled={disabled || points.length <= 2} aria-label={t('parc.alert.point.del', { day: String(p.day) })} onClick={() => onChange(points.filter((_, k) => k !== i))}>
                  ×
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="btn btn-ghost btn-sm" disabled={disabled} onClick={() => onChange([...points, { day: (points[points.length - 1]?.day ?? 0) + 1, value: points[points.length - 1]?.value ?? 0 }].sort((a, b) => a.day - b.day))}>
        + {t('parc.alert.point.add')}
      </button>
    </fieldset>
  );
}

const OPS: AlertDoc['op'][] = ['>', '>=', '<', '<='];
const SEVERITIES: AlertDoc['severity'][] = ['info', 'attention', 'critique'];
const PROPOSE: ('' | NonNullable<AlertDoc['propose']>)[] = ['', 'disease_signal', 'task', 'service_request'];

export function Alerts() {
  const { doc, readOnly, update } = useEditor();
  return (
    <ListEditor<AlertDoc>
      id="sec-seuils"
      listKey="alerts"
      issuePrefix="alerts"
      title={t('parc.alert.title')}
      help={t('parc.alert.help')}
      addLabel={t('parc.alert.add')}
      emptyHelp={t('parc.alert.empty')}
      newCodeBase="nouveau_seuil"
      nameOf={(x, d) => (x.label_key ? labelOf(d, x.label_key) : '') || x.code}
      fieldKeys={['threshold']}
      makeNew={(d, code) => {
        const key = `alerte.${code}`;
        return {
          item: { code, kpi: d.kpis?.[0]?.code ?? '', op: '>', threshold: 0, severity: 'attention', label_key: key, sources: d.sources?.[0] ? [d.sources[0].code] : [] } as AlertDoc,
          doc: { ...d, i18n: { ...(d.i18n ?? {}), fr: { ...(d.i18n?.fr ?? {}), [key]: t('parc.alert.add') } } },
        };
      }}
      columns={[
        { header: t('parc.alert.col.alert'), cell: (x, d) => sourcesColumn<AlertDoc>(d).cell(x, d) },
        { header: t('parc.alert.col.cond'), cell: (x) => `${x.kpi} ${x.op}` },
        { header: t('parc.alert.col.threshold'), cell: (x) => (x.threshold_curve ? t('parc.alert.curveShort', { n: String(x.threshold_curve.length) }) : x.threshold !== undefined ? num(x.threshold, Number.isInteger(x.threshold) ? 0 : 1) : '—') },
        { header: t('parc.alert.col.severity'), cell: (x) => <span className={`pc-sev pc-sev-${x.severity}`}>{t(`parc.alert.severity.${x.severity}`)}</span> },
        {
          header: t('parc.alert.col.propose'),
          cell: (x) => (x.propose ? `${t(`parc.alert.propose.${x.propose}`)}${x.blocks?.length ? ` · ${x.blocks.map((b) => t(`parc.alert.blocks.${b}`)).join(', ')}` : ''}` : t('parc.alert.propose.none')),
        },
      ]}
      renderForm={(x, patch) => {
        const curve = x.threshold_curve !== undefined;
        return (
          <>
            <SelectField label={t('parc.alert.kpi')} value={x.kpi} disabled={readOnly} onChange={(v) => patch({ kpi: v })} options={[...(doc.kpis ?? []).map((k) => ({ value: k.code, label: k.code })), ...((doc.kpis ?? []).some((k) => k.code === x.kpi) ? [] : [{ value: x.kpi, label: x.kpi }])]} />
            <SelectField<AlertDoc['op']> label={t('parc.alert.op')} value={x.op} disabled={readOnly} onChange={(v) => v && patch({ op: v })} options={OPS.map((o) => ({ value: o, label: o }))} />
            <SelectField<'fixed' | 'curve'>
              label={t('parc.alert.mode')}
              value={curve ? 'curve' : 'fixed'}
              disabled={readOnly}
              onChange={(v) => patch(v === 'curve' ? { threshold: undefined, threshold_curve: [{ day: 0, value: x.threshold ?? 0 }, { day: 1, value: x.threshold ?? 0 }] } : { threshold_curve: undefined, threshold: x.threshold_curve?.[0]?.value ?? 0 })}
              options={[{ value: 'fixed', label: t('parc.alert.mode.fixed') }, { value: 'curve', label: t('parc.alert.mode.curve') }]}
            />
            {curve ? <CurveEditor name={t('parc.alert.curve')} points={x.threshold_curve ?? []} disabled={readOnly} onChange={(p) => patch({ threshold_curve: p })} /> : <NumField label={t('parc.alert.value')} value={x.threshold} disabled={readOnly} onChange={(v) => patch({ threshold: v ?? 0 })} />}
            <SelectField<AlertDoc['severity']> label={t('parc.alert.col.severity')} value={x.severity} disabled={readOnly} onChange={(v) => v && patch({ severity: v })} options={SEVERITIES.map((s) => ({ value: s, label: t(`parc.alert.severity.${s}`) }))} />
            <SelectField<'' | NonNullable<AlertDoc['propose']>> label={t('parc.alert.col.propose')} value={x.propose ?? ''} disabled={readOnly} onChange={(v) => patch({ propose: v || undefined })} options={PROPOSE.map((p) => ({ value: p, label: p ? t(`parc.alert.propose.${p}`) : t('parc.alert.propose.none') }))} />
            <fieldset className="pc-fs pc-wide">
              <legend>{t('parc.alert.blocks')}</legend>
              {(['ventes', 'mouvements'] as const).map((b) => (
                <CheckField key={b} label={t(`parc.alert.blocks.${b}`)} checked={(x.blocks ?? []).includes(b)} disabled={readOnly} onChange={(on) => patch({ blocks: on ? [...(x.blocks ?? []), b] : (x.blocks ?? []).filter((k) => k !== b) })} />
              ))}
            </fieldset>
            {x.label_key && (
              <TextField
                label={t('parc.alert.text')}
                wide
                value={labelOf(doc, x.label_key)}
                disabled={readOnly}
                onChange={(v) => {
                  const key = x.label_key as string;
                  update((d) => ({ ...d, i18n: { ...(d.i18n ?? {}), fr: { ...(d.i18n?.fr ?? {}), [key]: v } } }));
                }}
              />
            )}
          </>
        );
      }}
    />
  );
}

export function Kpis() {
  const { readOnly } = useEditor();
  return (
    <ListEditor<KpiDoc>
      id="sec-objectifs"
      listKey="kpis"
      issuePrefix="kpis"
      title={t('parc.kpi.title')}
      addLabel={t('parc.kpi.add')}
      emptyHelp={t('parc.kpi.empty')}
      newCodeBase="nouvel_objectif"
      labelEditable={false}
      nameOf={(x) => x.code}
      fieldKeys={['target']}
      makeNew={(d, code) => ({ item: { code, kpi: code, direction: 'max', target: 0, tolerance_pct: 0, sources: d.sources?.[0] ? [d.sources[0].code] : [] } as KpiDoc })}
      columns={[
        { header: t('parc.kpi.col.kpi'), cell: (x, d) => sourcesColumn<KpiDoc>(d).cell(x, d) },
        { header: t('parc.kpi.col.target'), cell: (x) => (x.curve ? t('parc.kpi.curve', { n: String(x.curve.length) }) : `${x.direction === 'max' ? '≤' : '≥'} ${x.target ?? '—'}${x.unit ? ` ${x.unit}` : ''}`) },
        { header: t('parc.kpi.col.tolerance'), cell: (x) => (x.tolerance_pct ? `± ${x.tolerance_pct} %` : '—') },
        { header: t('parc.kpi.col.baseline'), cell: (x) => (x.baseline ? t('parc.kpi.baseline.yes') : '—') },
      ]}
      renderForm={(x, patch) => (
        <>
          <TextField label={t('parc.alert.kpi')} mono value={x.kpi} maxLength={50} disabled={readOnly} onChange={(v) => patch({ kpi: v })} />
          <SelectField<'max' | 'min'> label={t('parc.kpi.direction')} value={x.direction} disabled={readOnly} onChange={(v) => v && patch({ direction: v })} options={[{ value: 'max', label: t('parc.kpi.direction.max') }, { value: 'min', label: t('parc.kpi.direction.min') }]} />
          {x.curve ? <CurveEditor name={t('parc.kpi.target')} points={x.curve} disabled={readOnly} onChange={(p) => patch({ curve: p })} /> : <NumField label={t('parc.kpi.target')} value={x.target} disabled={readOnly} onChange={(v) => patch({ target: v })} />}
          <TextField label={t('parc.task.unit')} value={x.unit ?? ''} maxLength={20} disabled={readOnly} onChange={(v) => patch({ unit: v || undefined })} />
          <NumField label={t('parc.kpi.tolerance')} min={0} max={100} value={x.tolerance_pct} disabled={readOnly} onChange={(v) => patch({ tolerance_pct: v })} />
          <CheckField label={t('parc.kpi.baseline')} checked={!!x.baseline} disabled={readOnly} onChange={(v) => patch({ baseline: v || undefined })} />
          <CheckField label={t('parc.kpi.provisional')} checked={!!x.provisional} disabled={readOnly} onChange={(v) => patch({ provisional: v || undefined })} />
        </>
      )}
    />
  );
}
