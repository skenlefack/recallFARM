/** Informations generales : titre, duree, difficulte (D-17 P-13), effet a la publication, date de depart, rappels de preparation. */
import type { Difficulty, UpgradeMode } from '../../../api/parcours';
import { t } from '../../../lib/i18n';
import { labelOf, withLabel } from '../model';
import { CheckField, Heading, NumField, SelectField, TextField, ToValidate } from '../parts';
import { useEditor } from '../useDraft';

const DIFFS: Difficulty[] = ['facile', 'moyen', 'exigeant'];
const UPGRADES: UpgradeMode[] = ['nouveaux_lots', 'proposee', 'imposee_sanitaire'];

export default function General() {
  const { doc, update, readOnly } = useEditor();
  const titleKey = doc.title_key ?? 'parcours.titre';
  const summaryKey = doc.summary_key ?? 'parcours.resume';
  const adj = doc.start_date_adjust;
  return (
    <section className="pc-section" aria-labelledby="sec-general">
      <Heading id="sec-general" title={t('parc.gen.title')} toValidate={doc.a_valider ? 1 : 0} />
      {doc.derived_from && <p className="pc-muted">{t('parc.gen.derived', { code: doc.derived_from.code, version: doc.derived_from.version })}</p>}
      {doc.base && <p className="pc-muted">{t('parc.gen.base', { code: doc.base.code, range: doc.base.version_range })}</p>}
      {doc.a_valider && (
        <p className="pc-tv-note">
          <ToValidate ai={false} /> {t('parc.ed.sourcesNote')}
        </p>
      )}
      <div className="pc-form pc-form-row">
        <TextField label={t('parc.gen.titleFr')} wide value={labelOf(doc, titleKey)} maxLength={200} disabled={readOnly} onChange={(v) => update((d) => ({ ...withLabel(d, 'fr', titleKey, v), title_key: titleKey }))} />
        <TextField label={t('parc.gen.titleEn')} wide value={doc.i18n?.en?.[titleKey] ?? ''} maxLength={200} disabled={readOnly} onChange={(v) => update((d) => ({ ...withLabel(d, 'en', titleKey, v), title_key: titleKey }))} />
        <TextField label={t('parc.gen.summary')} wide value={labelOf(doc, summaryKey)} disabled={readOnly} onChange={(v) => update((d) => ({ ...withLabel(d, 'fr', summaryKey, v), summary_key: summaryKey }))} />
        <NumField label={t('parc.gen.duration')} integer min={1} max={3650} value={doc.duration_days} disabled={readOnly} onChange={(v) => update((d) => ({ ...d, duration_days: v }))} />
        <SelectField<Difficulty> label={t('parc.gen.difficulty')} hint={t('parc.gen.difficulty.help')} value={doc.difficulte ?? ''} disabled={readOnly} onChange={(v) => update((d) => ({ ...d, difficulte: v || undefined }))} options={[{ value: '', label: t('parc.gen.difficulty.none') }, ...DIFFS.map((k) => ({ value: k, label: t(`parc.gen.difficulty.${k}`) }))]} />
        <SelectField<UpgradeMode> label={t('parc.gen.upgrade')} value={doc.upgrade ?? 'nouveaux_lots'} disabled={readOnly} onChange={(v) => v && update((d) => ({ ...d, upgrade: v }))} options={UPGRADES.map((k) => ({ value: k, label: t(`parc.upgrade.${k}`) }))} />
        <NumField label={t('parc.gen.startBefore')} integer min={0} max={30} value={adj?.max_days_before} disabled={readOnly} onChange={(v) => update((d) => ({ ...d, start_date_adjust: { max_days_before: v ?? 0, max_days_after: d.start_date_adjust?.max_days_after ?? 0 } }))} />
        <NumField label={t('parc.gen.startAfter')} integer min={0} max={90} value={adj?.max_days_after} disabled={readOnly} onChange={(v) => update((d) => ({ ...d, start_date_adjust: { max_days_before: d.start_date_adjust?.max_days_before ?? 0, max_days_after: v ?? 0 } }))} />
        <NumField label={t('parc.gen.lead')} integer min={0} max={90} value={doc.lead_days} disabled={readOnly} onChange={(v) => update((d) => ({ ...d, lead_days: v }))} />
        <CheckField label={t('parc.gen.personal')} checked={doc.allow_personal_tasks !== false} disabled={readOnly} onChange={(v) => update((d) => ({ ...d, allow_personal_tasks: v }))} />
      </div>
    </section>
  );
}
