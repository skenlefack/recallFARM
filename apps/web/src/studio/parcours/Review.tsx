/** C06 · Relecture experte : confirmation des points « a valider » un par un, controles du moteur, decision (valider / renvoyer). */
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import { parcoursApi, type ParcoursDocument, type ParcoursStatus } from '../../api/parcours';
import { useAuth } from '../../admin/auth';
import { EmptyState, useToast } from '../../components/ui';
import { t } from '../../lib/i18n';
import { isEditor, labelOf, SECTION_LIST, type SectionKey } from './model';
import { SourceTags, StatusBadge, ToValidate } from './parts';
import { useEditor } from './useDraft';

export interface Marker {
  id: string;
  section: SectionKey | 'general';
  name: string;
  summary: string;
  sources: string[];
}

/** Points « a valider » du document : meme identifiant que celui attendu par `acknowledged_markers` (liste[code]). */
export function markersOf(doc: ParcoursDocument): Marker[] {
  const out: Marker[] = [];
  if (doc.a_valider) out.push({ id: 'version', section: 'general', name: labelOf(doc, doc.title_key) || doc.code, summary: '', sources: [] });
  for (const [section, key] of Object.entries(SECTION_LIST) as [SectionKey, keyof ParcoursDocument][]) {
    for (const raw of ((doc[key] as unknown as Record<string, unknown>[] | undefined) ?? [])) {
      if (raw.a_valider !== true) continue;
      const it = raw as { code: string; label_key?: string; sources?: string[] };
      out.push({ id: `${String(key)}[${it.code}]`, section, name: (it.label_key ? labelOf(doc, it.label_key) : '') || it.code, summary: summary(raw), sources: it.sources ?? [] });
    }
  }
  return out;
}

function summary(x: Record<string, unknown>): string {
  const keys = ['day', 'offset_days', 'every_days', 'from_day', 'to_day', 'default', 'min', 'max', 'threshold', 'target', 'withdrawal_meat_days', 'ration_g_per_subject_day', 'quantity'];
  const parts = keys.filter((k) => x[k] !== undefined).map((k) => `${k} ${String(x[k])}`);
  const w = x.window as { before_days: number; after_days: number } | undefined;
  if (w) parts.push(`window −${w.before_days} / +${w.after_days}`);
  return parts.join(' · ');
}

const BAR: ParcoursStatus[] = ['brouillon', 'en_revision', 'valide', 'publie', 'archive'];
const short = (h: string) => `${h.slice(0, 4)}…${h.slice(-4)}`;

export default function Review() {
  const { version, doc } = useEditor();
  const { me } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const markers = useMemo(() => markersOf(doc), [doc]);
  const [done, setDone] = useState<Set<string>>(new Set());
  const [comments, setComments] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const checks = useQuery({ queryKey: ['parcours-validate', version.id, version.content_hash], queryFn: () => parcoursApi.validate(version.id) });
  const inReview = version.status === 'en_revision';
  const can = (a: string) => (version.allowed_actions ?? []).includes(a as never);
  const mine = isEditor(version, me?.id);
  const left = markers.filter((m) => !done.has(m.id)).length;
  const errors = checks.data?.errors ?? [];

  const comment = () =>
    Object.entries(comments)
      .filter(([, v]) => v.trim())
      .map(([k, v]) => `${markers.find((m) => m.id === k)?.name ?? k} : ${v.trim()}`)
      .join('\n')
      .slice(0, 4000);

  const decide = useMutation({
    mutationFn: (action: 'valider' | 'refuser') =>
      parcoursApi.transition(version.id, {
        action,
        content_hash: version.content_hash,
        ...(comment() ? { comment: comment() } : {}),
        ...(action === 'valider' ? { acknowledged_markers: markers.length > 0 && done.size === markers.length ? markers.map((m) => m.id) : [] } : { reason }),
      }),
    onSuccess: (v, action) => {
      qc.setQueryData(['parcours-version', version.id], v);
      void qc.invalidateQueries({ queryKey: ['parcours'] });
      setError('');
      toast(t(action === 'valider' ? 'parc.review.done.validated' : 'parc.review.done.sent'));
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : t('parc.ed.saveFailed')),
  });

  return (
    <section className="pc-section" aria-labelledby="sec-review">
      <div className="pc-sec-head">
        <h2 id="sec-review">{t('parc.review.title')}</h2>
      </div>
      <ol className="pc-bar" aria-label={t('parc.review.bar')}>
        {BAR.map((s, i) => (
          <li key={s} aria-current={version.status === s ? 'step' : undefined} className={version.status === s ? 'pc-bar-on' : ''}>
            <span className="pc-bar-n">{i + 1}</span> <StatusBadge status={s} />
          </li>
        ))}
      </ol>

      <div className="pc-review-grid">
        <div>
          <div className="pc-sec-head">
            <div>
              <h3 id="rev-points">{t('parc.review.points', { n: String(markers.length) })}</h3>
              <p className="pc-muted">{t('parc.review.help')}</p>
            </div>
            <div className="pc-sec-actions">
              <span className="pc-muted" role="status">
                {t('parc.review.confirmed', { done: String(done.size), total: String(markers.length) })}
              </span>
              <button type="button" className="btn btn-ghost btn-sm" disabled={!inReview || !can('valider') || markers.length === 0} onClick={() => setDone(new Set(markers.map((m) => m.id)))}>
                {t('parc.review.all')}
              </button>
            </div>
          </div>
          {markers.length === 0 ? (
            <EmptyState title={t('parc.review.points', { n: '0' })}>{t('parc.review.none')}</EmptyState>
          ) : (
            <ul className="pc-points" aria-labelledby="rev-points">
              {markers.map((m) => {
                const checked = done.has(m.id);
                return (
                  <li key={m.id} className={checked ? 'pc-pt-done' : ''}>
                    <label className="pc-pt-main">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!inReview || !can('valider')}
                        aria-label={t('parc.review.confirm', { name: m.name })}
                        onChange={(e) => setDone((s) => (e.target.checked ? new Set(s).add(m.id) : new Set([...s].filter((k) => k !== m.id))))}
                      />
                      <span className="pc-pt-sec">{m.section === 'general' ? t('parc.section.general') : t(`parc.section.${m.section}`)}</span>
                      <strong>{m.name}</strong>
                      {m.summary && <span className="pc-mono pc-muted">{m.summary}</span>}
                      <SourceTags ids={m.sources} sources={doc.sources} />
                    </label>
                    <button type="button" className="pc-link" aria-expanded={open === m.id} onClick={() => setOpen(open === m.id ? null : m.id)}>
                      {t('parc.review.comment')}
                    </button>
                    {comments[m.id] && open !== m.id && <p className="pc-pt-comment">{comments[m.id]}</p>}
                    {open === m.id && (
                      <div className="pc-pt-edit">
                        <label htmlFor={`c-${m.id}`}>{t('parc.review.comment.label', { name: m.name })}</label>
                        <textarea id={`c-${m.id}`} rows={2} maxLength={1000} value={comments[m.id] ?? ''} onChange={(e) => setComments((c) => ({ ...c, [m.id]: e.target.value }))} />
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(null)}>
                          {t('parc.review.comment.add')}
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <h3>{t('parc.review.checks')}</h3>
          {checks.isLoading ? (
            <p className="pc-muted" role="status">
              {t('parc.ed.loading')}
            </p>
          ) : errors.length === 0 ? (
            <p className="pc-ok">{t('parc.review.checks.ok')}</p>
          ) : (
            <div className="pc-banner pc-banner-err" role="alert">
              <p>{t('parc.review.checks.errors', { n: String(errors.length) })}</p>
              <ul>
                {errors.map((i) => (
                  <li key={`${i.path}:${i.code}`}>
                    {i.message} <code>{i.path} · {i.code}</code>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <aside className="pc-decision" aria-label={t('parc.review.decision')}>
          {version.attestation && (
            <div className="pc-attest">
              <h3>{t('parc.review.title')}</h3>
              <p>
                {version.attestation.validator_display ?? t(`parc.attest.${version.attestation.quality}`)} · {version.attestation.validated_at.slice(0, 10)}
              </p>
              <p className="pc-mono pc-muted">{short(version.attestation.content_hash)}</p>
            </div>
          )}
          <h3>{t('parc.review.decision')}</h3>
          {!inReview ? (
            <p className="pc-muted">{t('parc.review.notInReview')}</p>
          ) : mine ? (
            <p className="pc-banner pc-banner-info" role="status">
              {t('parc.review.author')}
            </p>
          ) : !can('valider') && !can('refuser') ? (
            <p className="pc-banner pc-banner-info" role="status">
              {t('parc.review.noRight')}
            </p>
          ) : (
            <>
              <button type="button" className="btn btn-primary" disabled={!can('valider') || left > 0 || errors.length > 0 || decide.isPending} onClick={() => decide.mutate('valider')}>
                {t('parc.review.validate')}
              </button>
              <p className="pc-hint">{left > 0 ? t('parc.review.validate.hint', { n: String(left) }) : t('parc.review.validate.hash', { hash: short(version.content_hash) })}</p>
              <div className="pc-field">
                <label htmlFor="rev-reason">{t('parc.review.reason')}</label>
                <textarea id="rev-reason" rows={3} maxLength={1000} value={reason} placeholder={t('parc.review.reason.min')} onChange={(e) => setReason(e.target.value)} />
              </div>
              <button type="button" className="btn btn-ghost" disabled={!can('refuser') || reason.trim().length < 10 || decide.isPending} onClick={() => decide.mutate('refuser')}>
                {t('parc.review.send')}
              </button>
            </>
          )}
          {error && (
            <p className="pc-banner pc-banner-err" role="alert">
              {error}
            </p>
          )}
          <h3>{t('parc.review.rules')}</h3>
          <ul className="pc-rules">
            <li>{t('parc.review.rule.four')}</li>
            <li>{t('parc.review.rule.admin')}</li>
            <li>{t('parc.review.rule.frozen')}</li>
          </ul>
          {markers.length > 0 && (
            <p>
              <ToValidate n={markers.length} />
            </p>
          )}
        </aside>
      </div>
    </section>
  );
}
