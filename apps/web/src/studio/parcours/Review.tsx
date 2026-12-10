/** C06 · Relecture experte : confirmation des points « a valider » un par un, controles du moteur, decision (valider / renvoyer). */
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import { parcoursApi, type MarkerRef, type ParcoursAction, type ParcoursDocument, type ParcoursStatus } from '../../api/parcours';
import { useAuth } from '../../admin/auth';
import { EmptyState, useToast } from '../../components/ui';
import { t } from '../../lib/i18n';
import { isEditor, labelOf, SECTION_LIST, type SectionKey } from './model';
import { SourceTags, StatusBadge, ToValidate } from './parts';
import { useEditor } from './useDraft';

export interface Marker {
  ref: MarkerRef;
  key: string;
  section: SectionKey | 'general' | 'jalons';
  name: string;
  summary: string;
  sources: string[];
}

const keyOf = (r: MarkerRef) => `${r.list ?? 'version'}:${r.code ?? ''}`;
const LIST_TO_SECTION = Object.fromEntries(Object.entries(SECTION_LIST).map(([s, l]) => [l, s])) as Record<string, SectionKey>;

/** Champs resumes dans l'ecran de relecture, avec leur libelle : jamais de nom de cle brute. */
const FIELDS = ['day', 'offset_days', 'every_days', 'from_day', 'to_day', 'default', 'min', 'max', 'threshold', 'target', 'withdrawal_meat_days', 'ration_g_per_subject_day', 'quantity', 'max_shift_days'] as const;

function summary(x: Record<string, unknown>): string {
  const parts: string[] = FIELDS.filter((k) => x[k] !== undefined).map((k) => `${t(`parc.mk.${k}`)} ${String(x[k])}`);
  const w = x.window as { before_days: number; after_days: number } | undefined;
  if (w) parts.push(`${t('parc.mk.window')} −${w.before_days} / +${w.after_days}`);
  return parts.join(' · ');
}

type Listed = Record<string, { code: string; a_valider?: boolean }[] | undefined>;

/**
 * Points « a valider » : la liste est celle du serveur (`version.marked`, MarkerRef { list, code }) ; a defaut, deduite du document.
 * Les jalons en font partie. L'ecran dit si le compte du serveur differe de la liste affichee.
 */
export function markersOf(doc: ParcoursDocument, marked?: MarkerRef[]): Marker[] {
  const lists = [...Object.values(SECTION_LIST), 'milestones'] as const;
  const refs: MarkerRef[] =
    marked ??
    [
      ...(doc.a_valider ? [{ list: null, code: null } as MarkerRef] : []),
      ...lists.flatMap((l) => ((doc as unknown as Listed)[l] ?? []).filter((x) => x.a_valider === true).map((x) => ({ list: l, code: x.code }) as MarkerRef)),
    ];
  return refs.map((ref) => {
    if (ref.list === null) return { ref, key: keyOf(ref), section: 'general', name: labelOf(doc, doc.title_key) || doc.code, summary: '', sources: [] };
    const raw = (((doc as unknown as Record<string, Record<string, unknown>[] | undefined>)[ref.list] ?? []).find((x) => x.code === ref.code) ?? { code: ref.code }) as Record<string, unknown>;
    const it = raw as { code: string; label_key?: string; sources?: string[] };
    return {
      ref,
      key: keyOf(ref),
      section: ref.list === 'milestones' ? 'jalons' : (LIST_TO_SECTION[ref.list] ?? 'general'),
      name: (it.label_key ? labelOf(doc, it.label_key) : '') || it.code,
      summary: summary(raw),
      sources: it.sources ?? [],
    };
  });
}

const BAR: ParcoursStatus[] = ['brouillon', 'en_revision', 'valide', 'publie', 'archive'];
const short = (h: string) => `${h.slice(0, 4)}…${h.slice(-4)}`;

export default function Review() {
  const { version, doc } = useEditor();
  const { me } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const markers = useMemo(() => markersOf(doc, version.marked), [doc, version.marked]);
  const [done, setDone] = useState<Set<string>>(new Set());
  const [comments, setComments] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const checks = useQuery({ queryKey: ['parcours-validate', version.id, version.content_hash], queryFn: () => parcoursApi.validate(version.id) });
  const inReview = version.status === 'en_revision';
  // les droits viennent de `allowed_actions` seulement : le serveur sait si l'appelant a une attestation active
  const can = (a: ParcoursAction) => (version.allowed_actions ?? []).includes(a);
  const mine = isEditor(version, me?.id);
  const left = markers.filter((m) => !done.has(m.key)).length;
  const errors = checks.data?.errors ?? [];
  const mismatch = version.markers !== markers.length;

  const comment = () =>
    Object.entries(comments)
      .filter(([, v]) => v.trim())
      .map(([k, v]) => `${markers.find((m) => m.key === k)?.name ?? k} : ${v.trim()}`)
      .join('\n')
      .slice(0, 4000);

  const decide = useMutation({
    mutationFn: (action: 'valider' | 'refuser') =>
      parcoursApi.transition(version.id, {
        action,
        content_hash: version.content_hash,
        ...(comment() ? { comment: comment() } : {}),
        ...(action === 'valider' ? { acknowledged_markers: markers.filter((m) => done.has(m.key)).map((m) => m.ref) } : { reason }),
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
      {mismatch && (
        <p className="pc-banner pc-banner-warn" role="alert">
          {t('parc.review.mismatch', { server: String(version.markers), shown: String(markers.length) })}
        </p>
      )}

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
              <button type="button" className="btn btn-ghost btn-sm" disabled={!inReview || !can('valider') || markers.length === 0} onClick={() => setDone(new Set(markers.map((m) => m.key)))}>
                {t('parc.review.all')}
              </button>
            </div>
          </div>
          {markers.length === 0 ? (
            <EmptyState title={t('parc.review.points', { n: '0' })}>{t('parc.review.none')}</EmptyState>
          ) : (
            <ul className="pc-points" aria-labelledby="rev-points">
              {markers.map((m) => {
                const checked = done.has(m.key);
                return (
                  <li key={m.key} className={checked ? 'pc-pt-done' : ''}>
                    <label className="pc-pt-main">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!inReview || !can('valider')}
                        aria-label={t('parc.review.confirm', { name: m.name })}
                        onChange={(e) => setDone((s) => (e.target.checked ? new Set(s).add(m.key) : new Set([...s].filter((k) => k !== m.key))))}
                      />
                      <span className="pc-pt-sec">{m.section === 'general' ? t('parc.section.general') : m.section === 'jalons' ? t('parc.mk.milestones') : t(`parc.section.${m.section}`)}</span>
                      <strong>{m.name}</strong>
                      {m.summary && <span className="pc-mono pc-muted">{m.summary}</span>}
                      <SourceTags ids={m.sources} sources={doc.sources} />
                    </label>
                    <button type="button" className="pc-link" aria-expanded={open === m.key} onClick={() => setOpen(open === m.key ? null : m.key)}>
                      {t('parc.review.comment')}
                    </button>
                    {comments[m.key] && open !== m.key && <p className="pc-pt-comment">{comments[m.key]}</p>}
                    {open === m.key && (
                      <div className="pc-pt-edit">
                        <label htmlFor={`c-${m.key}`}>{t('parc.review.comment.label', { name: m.name })}</label>
                        <textarea id={`c-${m.key}`} rows={2} maxLength={1000} value={comments[m.key] ?? ''} onChange={(e) => setComments((c) => ({ ...c, [m.key]: e.target.value }))} />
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
          ) : !can('valider') && !can('refuser') ? (
            // le message des quatre yeux n'est donne que si `valider` manque ET que l'appelant a ecrit la version
            <p className="pc-banner pc-banner-info" role="status">
              {mine ? t('parc.review.author') : t('parc.review.noRight')}
            </p>
          ) : (
            <>
              {mine && !can('valider') && (
                <p className="pc-banner pc-banner-info" role="status">
                  {t('parc.review.author')}
                </p>
              )}
              <button type="button" className="btn btn-primary" disabled={!can('valider') || left > 0 || checks.isLoading || errors.length > 0 || decide.isPending} onClick={() => decide.mutate('valider')}>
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
