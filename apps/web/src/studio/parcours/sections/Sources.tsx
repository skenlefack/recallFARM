/** Sources citees : champs saisis en texte brut ; liens https seulement, affiches avec leur domaine (SEC-PARC-19). */
import { useState } from 'react';
import type { SourceDoc } from '../../../api/parcours';
import { EmptyState } from '../../../components/ui';
import { t } from '../../../lib/i18n';
import { moveItem, removeAt, safeSourceHost, uniqueCode } from '../model';
import { Heading, NumField, RowActions, SelectField, TextField } from '../parts';
import { useEditor } from '../useDraft';

const KINDS: SourceDoc['kind'][] = ['fao', 'minepia', 'omsa', 'institut', 'fabricant', 'structure', 'autre'];
const LISTS = ['phases', 'tasks', 'health_steps', 'feeding', 'biosecurity', 'kpis', 'alerts', 'params', 'budget_lines'] as const;

/** Nombre d'elements du document qui citent cette source : sources de l'element, sources par valeur (`field_sources`) et jalons. */
export function citations(doc: Record<string, unknown>, code: string): number {
  let n = 0;
  for (const k of [...LISTS, 'milestones'] as const) {
    for (const it of (doc[k] as { sources?: string[]; field_sources?: Record<string, string[]> }[] | undefined) ?? []) {
      if (it.sources?.includes(code) || Object.values(it.field_sources ?? {}).some((l) => l.includes(code))) n++;
    }
  }
  return n;
}

export default function Sources() {
  const { doc, update, readOnly } = useEditor();
  const list = doc.sources ?? [];
  const [msg, setMsg] = useState('');
  const set = (i: number, part: Partial<SourceDoc>) => update((d) => ({ ...d, sources: (d.sources ?? []).map((s, k) => (k === i ? { ...s, ...part } : s)) }));
  const add = () => update((d) => ({ ...d, sources: [...(d.sources ?? []), { code: uniqueCode((d.sources ?? []).map((s) => s.code), 'nouvelle_source'), kind: 'autre', title: t('parc.src.add'), publisher: t('parc.src.unknownPublisher'), year: new Date().getFullYear() }] }));
  const del = (i: number) => {
    const n = citations(doc as unknown as Record<string, unknown>, list[i].code);
    if (n > 0) return setMsg(t('parc.src.inUse', { n: String(n) }));
    setMsg('');
    update((d) => ({ ...d, sources: removeAt(d.sources ?? [], i) }));
  };
  return (
    <section className="pc-section" aria-labelledby="sec-sources">
      <Heading id="sec-sources" title={t('parc.src.title')} count={list.length} help={t('parc.src.help')} actions={<button type="button" className="btn btn-primary btn-sm" disabled={readOnly} onClick={add}>+ {t('parc.src.add')}</button>} />
      {msg && (
        <p className="pc-banner pc-banner-err" role="alert">
          {msg}
        </p>
      )}
      {list.length === 0 ? (
        <EmptyState title={t('parc.src.title')}>{t('parc.src.empty')}</EmptyState>
      ) : (
        <ul className="pc-cards">
          {list.map((s, i) => {
            const host = safeSourceHost(s.url);
            const badUrl = !!s.url && !host;
            return (
              <li key={s.code} className="pc-card">
                <div className="pc-card-head">
                  <strong className="pc-mono">{s.code}</strong>
                  <span className="pc-muted">{t('parc.src.col.kind')} : {t(`parc.src.kind.${s.kind}`)}</span>
                  <RowActions name={s.code} index={i} total={list.length} readOnly={readOnly} onMove={(d) => update((x) => ({ ...x, sources: moveItem(x.sources ?? [], i, d) }))} onDelete={() => del(i)} />
                </div>
                <div className="pc-form pc-form-row">
                  <TextField label={t('parc.src.col.title')} wide value={s.title} maxLength={300} disabled={readOnly} onChange={(v) => set(i, { title: v })} />
                  <TextField label={t('parc.src.col.publisher')} value={s.publisher} maxLength={200} disabled={readOnly} onChange={(v) => set(i, { publisher: v })} />
                  <NumField label={t('parc.src.col.year')} integer min={1950} max={2100} value={s.year} disabled={readOnly} onChange={(v) => set(i, { year: v ?? s.year })} />
                  <SelectField<SourceDoc['kind']> label={t('parc.src.col.kind')} value={s.kind} disabled={readOnly} onChange={(v) => v && set(i, { kind: v })} options={KINDS.map((k) => ({ value: k, label: t(`parc.src.kind.${k}`) }))} />
                  <TextField label={t('parc.src.url')} wide mono value={s.url ?? ''} maxLength={500} disabled={readOnly} error={badUrl ? t('parc.src.url.bad') : undefined} onChange={(v) => set(i, { url: v || undefined })} />
                  {host && (
                    <p className="pc-hint">
                      <a href={s.url} target="_blank" rel="noopener noreferrer">
                        {host}
                      </a>
                    </p>
                  )}
                  <TextField label={t('parc.src.note')} wide value={s.note ?? ''} maxLength={1000} disabled={readOnly} onChange={(v) => set(i, { note: v || undefined })} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
