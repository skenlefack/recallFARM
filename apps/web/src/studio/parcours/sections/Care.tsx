/** C03 · Protocole sanitaire, alimentation, biosecurite. Les etapes sanitaires sont toujours indispensables (dossier). */
import type { BiosecurityDoc, FeedingDoc, HealthStepDoc } from '../../../api/parcours';
import { t } from '../../../lib/i18n';
import { labelOf } from '../model';
import { ListEditor, sourcesColumn } from '../ListEditor';
import { CheckField, NumField, SelectField, TextField } from '../parts';
import { useEditor } from '../useDraft';

const win = (w: HealthStepDoc['window']) => (w ? `−${w.before_days} / +${w.after_days}` : '—');

export function Sanitary() {
  const { readOnly } = useEditor();
  return (
    <ListEditor<HealthStepDoc>
      id="sec-sanitaire"
      listKey="health_steps"
      issuePrefix="health_steps"
      title={t('parc.health.title')}
      help={t('parc.health.help')}
      addLabel={t('parc.health.add')}
      emptyHelp={t('parc.health.empty')}
      newCodeBase="nouvelle_etape"
      nameOf={(x, d) => labelOf(d, x.label_key) || x.code}
      fieldKeys={['offset_days', 'window', 'withdrawal_meat_days']}
      makeNew={(d, code) => {
        const key = `soin.${code}`;
        return {
          item: { code, disease: 'a_preciser', offset_days: 0, window: { before_days: 0, after_days: 1 }, critical: true, label_key: key, sources: d.sources?.[0] ? [d.sources[0].code] : [] } as HealthStepDoc,
          doc: { ...d, i18n: { ...(d.i18n ?? {}), fr: { ...(d.i18n?.fr ?? {}), [key]: t('parc.health.add') } } },
        };
      }}
      columns={[
        { header: t('parc.health.col.step'), cell: (x, d) => sourcesColumn<HealthStepDoc>(d).cell(x, d) },
        { header: t('parc.health.col.disease'), cell: (x) => x.disease },
        { header: t('parc.health.col.day'), cell: (x) => <span className="pc-mono">{`J${x.offset_days}`}</span> },
        { header: t('parc.health.col.window'), cell: (x) => <span className="pc-mono">{win(x.window)}</span> },
        { header: t('parc.health.col.route'), cell: (x) => x.route ?? '—' },
        { header: t('parc.health.col.meat'), cell: (x) => (x.withdrawal_meat_days !== undefined ? `${x.withdrawal_meat_days} j` : '—') },
        { header: t('parc.health.col.critical'), cell: (x) => <span className={`pc-crit${x.critical !== false ? ' pc-crit-on' : ''}`}>{x.critical !== false ? t('parc.task.critical.yes') : t('parc.task.critical.no')}</span> },
      ]}
      renderForm={(x, patch) => {
        const w = x.window ?? { before_days: 0, after_days: 0 };
        return (
          <>
            <TextField label={t('parc.health.disease')} mono value={x.disease} maxLength={50} disabled={readOnly} onChange={(v) => patch({ disease: v })} />
            <NumField label={t('parc.health.offset')} integer min={-90} max={3649} value={x.offset_days} disabled={readOnly} onChange={(v) => patch({ offset_days: v ?? 0 })} />
            <NumField label={t('parc.task.before')} integer min={0} max={365} value={w.before_days} disabled={readOnly} onChange={(v) => patch({ window: { ...w, before_days: v ?? 0 } })} />
            <NumField label={t('parc.task.after')} integer min={0} max={365} value={w.after_days} disabled={readOnly} onChange={(v) => patch({ window: { ...w, after_days: v ?? 0 } })} />
            <TextField label={t('parc.health.route')} mono value={x.route ?? ''} maxLength={50} disabled={readOnly} onChange={(v) => patch({ route: v || undefined })} />
            <TextField label={t('parc.health.stock')} mono value={x.stock_item ?? ''} maxLength={50} disabled={readOnly} onChange={(v) => patch({ stock_item: v || undefined })} />
            <NumField label={t('parc.health.meat')} integer min={0} max={3650} value={x.withdrawal_meat_days} disabled={readOnly} hint={t('parc.health.sanitaryRule')} onChange={(v) => patch({ withdrawal_meat_days: v })} />
            <NumField label={t('parc.health.eggs')} integer min={0} max={3650} value={x.withdrawal_eggs_days} disabled={readOnly} onChange={(v) => patch({ withdrawal_eggs_days: v })} />
            <NumField label={t('parc.health.milk')} integer min={0} max={3650} value={x.withdrawal_milk_days} disabled={readOnly} onChange={(v) => patch({ withdrawal_milk_days: v })} />
            <CheckField label={t('parc.task.critical.yes')} checked={x.critical !== false} disabled={readOnly} onChange={(v) => patch({ critical: v })} />
          </>
        );
      }}
    />
  );
}

export function Feeding() {
  const { doc, readOnly } = useEditor();
  return (
    <ListEditor<FeedingDoc>
      id="sec-alimentation"
      listKey="feeding"
      issuePrefix="feeding"
      title={t('parc.feed.title')}
      addLabel={t('parc.feed.add')}
      emptyHelp={t('parc.feed.empty')}
      newCodeBase="nouvelle_ration"
      labelEditable={false}
      nameOf={(x) => x.code}
      fieldKeys={['ration_g_per_subject_day']}
      makeNew={(d, code) => ({ item: { code, phase: d.phases?.[0]?.code ?? '', stock_item: 'a_preciser', sources: d.sources?.[0] ? [d.sources[0].code] : [] } as FeedingDoc })}
      columns={[
        { header: t('parc.feed.col.ration'), cell: (x, d) => sourcesColumn<FeedingDoc>(d).cell(x, d) },
        { header: t('parc.feed.col.phase'), cell: (x, d) => labelOf(d, d.phases?.find((p) => p.code === x.phase)?.label_key) || x.phase },
        { header: t('parc.feed.col.stock'), cell: (x) => <span className="pc-mono">{x.stock_item}</span> },
        {
          header: t('parc.feed.col.qty'),
          cell: (x) => (x.ration_g_per_subject_day !== undefined ? t('parc.feed.gPerDay', { n: String(x.ration_g_per_subject_day) }) : x.ration_pct_biomass !== undefined ? `${x.ration_pct_biomass} %` : '—'),
        },
        { header: t('parc.feed.col.water'), cell: (x) => (x.water_ml_per_subject_day !== undefined ? t('parc.feed.mlPerDay', { n: String(x.water_ml_per_subject_day) }) : '—') },
      ]}
      renderForm={(x, patch) => (
        <>
          <SelectField label={t('parc.feed.col.phase')} value={x.phase} disabled={readOnly} onChange={(v) => patch({ phase: v })} options={(doc.phases ?? []).map((p) => ({ value: p.code, label: labelOf(doc, p.label_key) }))} />
          <TextField label={t('parc.feed.stock')} mono value={x.stock_item} maxLength={50} disabled={readOnly} onChange={(v) => patch({ stock_item: v })} />
          <NumField label={t('parc.feed.ration')} min={0} max={100000} value={x.ration_g_per_subject_day} disabled={readOnly} onChange={(v) => patch({ ration_g_per_subject_day: v })} />
          <NumField label={t('parc.feed.pct')} min={0} max={20} value={x.ration_pct_biomass} disabled={readOnly} onChange={(v) => patch({ ration_pct_biomass: v })} />
          <NumField label={t('parc.feed.water')} min={0} max={1000000} value={x.water_ml_per_subject_day} disabled={readOnly} onChange={(v) => patch({ water_ml_per_subject_day: v })} />
        </>
      )}
    />
  );
}

export function Biosecurity() {
  const { doc, readOnly } = useEditor();
  return (
    <ListEditor<BiosecurityDoc>
      id="sec-biosecurite"
      listKey="biosecurity"
      issuePrefix="biosecurity"
      title={t('parc.bio.title')}
      addLabel={t('parc.bio.add')}
      emptyHelp={t('parc.bio.empty')}
      newCodeBase="nouvelle_mesure"
      nameOf={(x, d) => labelOf(d, x.label_key) || x.code}
      fieldKeys={[]}
      makeNew={(d, code) => {
        const key = `bio.${code}`;
        return {
          item: { code, label_key: key, sources: d.sources?.[0] ? [d.sources[0].code] : [] } as BiosecurityDoc,
          doc: { ...d, i18n: { ...(d.i18n ?? {}), fr: { ...(d.i18n?.fr ?? {}), [key]: t('parc.bio.add') } } },
        };
      }}
      columns={[
        { header: t('parc.bio.col.measure'), cell: (x, d) => sourcesColumn<BiosecurityDoc>(d).cell(x, d) },
        { header: t('parc.bio.col.phase'), cell: (x, d) => (x.phase ? labelOf(d, d.phases?.find((p) => p.code === x.phase)?.label_key) || x.phase : t('parc.task.phase.none')) },
        { header: t('parc.bio.col.critical'), cell: (x) => <span className={`pc-crit${x.critical ? ' pc-crit-on' : ''}`}>{x.critical ? t('parc.task.critical.yes') : t('parc.task.critical.no')}</span> },
      ]}
      renderForm={(x, patch) => (
        <>
          <SelectField label={t('parc.bio.col.phase')} value={x.phase ?? ''} disabled={readOnly} onChange={(v) => patch({ phase: v || undefined })} options={[{ value: '', label: t('parc.task.phase.none') }, ...(doc.phases ?? []).map((p) => ({ value: p.code, label: labelOf(doc, p.label_key) }))]} />
          <TextField label={t('parc.bio.checklist')} mono value={x.checklist ?? ''} maxLength={50} disabled={readOnly} onChange={(v) => patch({ checklist: v || undefined })} />
          <CheckField label={t('parc.task.critical.yes')} checked={!!x.critical} disabled={readOnly} onChange={(v) => patch({ critical: v })} />
        </>
      )}
    />
  );
}
