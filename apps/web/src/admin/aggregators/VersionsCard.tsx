import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { aggApi, type Aggregator, type AggregatorMode, type AggregatorVersion, type SecretStatus } from '../../api/aggregators';
import { Card, Dialog, EmptyState, ErrorState, SkeletonRows, useToast } from '../../components/ui';
import { dateTime } from '../../lib/format';
import { t } from '../../lib/i18n';
import { useAuth } from '../auth';
import { ActionError, ReasonDialog, Row, VersionStatePill, aggregatorRights, newId, shortId, tOr } from './common';

const OPEN: string[] = ['brouillon', 'soumise', 'approuvee'];

/**
 * Quatre yeux (RG-PAR-04) : l'approbateur n'a ni ecrit la version, ni defini ses secrets en attente.
 * Le serveur refuse de toute facon (PAY-AGG-4YEUX) ; ici le bouton est desactive pour l'auteur.
 */
export function isSelfReview(v: Pick<AggregatorVersion, 'created_by' | 'editors'>, meId: string | undefined, secrets: Pick<SecretStatus, 'pending_generation' | 'set_by'>[]): boolean {
  if (!meId) return true;
  return v.created_by === meId || v.editors.includes(meId) || secrets.some((s) => s.pending_generation != null && s.set_by === meId);
}

function DiffList({ v }: { v: AggregatorVersion }) {
  const diff = v.diff_from_active;
  return (
    <section aria-labelledby="agg-diff-title" className="stack" style={{ gap: 6 }}>
      <h3 id="agg-diff-title" className="card-title" style={{ fontSize: 15 }}>
        {t('agg.version.diff')}
      </h3>
      {diff == null ? (
        <p className="muted small">{t('agg.version.diff.na')}</p>
      ) : diff.length === 0 ? (
        <p className="muted small">{t('agg.version.diff.none')}</p>
      ) : (
        <ul className="list-rows" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {diff.map((d) => (
            <li key={d.path}>
              <span>
                <strong>{t(`agg.diff.${d.op}`)}</strong> <span className="mono">{d.path}</span>
              </span>
              <span className="mono muted">
                {d.before !== undefined && <del>{JSON.stringify(d.before)}</del>} {d.after !== undefined && <ins>{JSON.stringify(d.after)}</ins>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Action sur une version : message de reussite, rechargement des donnees, puis suite eventuelle. */
function useAction<A>(refresh: () => void, fn: (a: A) => Promise<unknown>, done: string, after?: () => void) {
  const toast = useToast();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      toast(t(done));
      refresh();
      after?.();
    },
  });
}

function VersionDialog({ agg, number, onClose }: { agg: Aggregator; number: number | null; onClose: () => void }) {
  const { me } = useAuth();
  const rights = aggregatorRights(me);
  const qc = useQueryClient();
  const code = agg.code;
  const q = useQuery({ queryKey: ['admin-aggregator', code, 'version', number], queryFn: () => aggApi.version(code, number!), enabled: number != null });
  const v = q.data;
  const [text, setText] = useState('');
  const [mode, setMode] = useState<AggregatorMode>('integration');
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const [dialog, setDialog] = useState<'reject' | 'activate' | null>(null);
  useEffect(() => {
    if (v) {
      setText(JSON.stringify(v.descriptor, null, 2));
      setMode(v.mode ?? 'integration');
      setJsonError(null);
      setComment('');
    }
  }, [v?.sha256, v?.version, v?.state]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['admin-aggregator', code] });
    qc.invalidateQueries({ queryKey: ['admin-aggregators'] });
  };
  const save = useAction(refresh, 
    (d: Record<string, unknown>) => aggApi.updateDraft(code, number!, { descriptor: d, mode }),
    'agg.version.saved',
  );
  const submit = useAction(refresh, () => aggApi.submit(code, number!), 'agg.submit.done');
  const approve = useAction(refresh, () => aggApi.approve(code, number!, comment.trim() || undefined), 'agg.approve.done');
  const reject = useAction(refresh, (c: string) => aggApi.reject(code, number!, c), 'agg.reject.done', () => setDialog(null));
  const activate = useAction(refresh, (r: string) => aggApi.activate(code, number!, r), 'agg.activate.done', () => setDialog(null));

  const close = () => {
    for (const m of [save, submit, approve, reject, activate]) m.reset();
    setDialog(null);
    onClose();
  };
  const onSave = () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      setJsonError(t('agg.version.json.invalid'));
      return;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setJsonError(t('agg.version.json.object'));
      return;
    }
    setJsonError(null);
    save.mutate(parsed as Record<string, unknown>);
  };

  const editable = !!v && v.state === 'brouillon' && rights.write;
  const self = !!v && isSelfReview(v, me?.id, agg.secrets);
  const errors = v?.validation_errors ?? [];
  const lastError = [save, submit, approve, reject, activate].find((m) => m.error != null)?.error;
  return (
    <>
      <Dialog
        open={number != null && !dialog}
        onClose={close}
        size="lg"
        title={number != null ? t('agg.version.title', { n: String(number) }) : ''}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={close}>
              {t('agg.version.close')}
            </button>
            {v && rights.write && v.state === 'brouillon' && (
              <button type="button" className="btn btn-ghost" onClick={() => submit.mutate(undefined)} disabled={submit.isPending} aria-busy={submit.isPending} aria-describedby="agg-submit-help">
                {t('agg.submit')}
              </button>
            )}
            {v && rights.write && v.state === 'soumise' && (
              <>
                <button type="button" className="btn btn-ghost" onClick={() => setDialog('reject')}>
                  {t('agg.reject')}
                </button>
                <button type="button" className="btn btn-primary" onClick={() => approve.mutate(undefined)} disabled={self || approve.isPending} aria-busy={approve.isPending} aria-describedby={self ? 'agg-self-help' : undefined}>
                  {t('agg.approve')}
                </button>
              </>
            )}
            {v && rights.write && v.state === 'approuvee' && (
              <button type="button" className="btn btn-primary" onClick={() => setDialog('activate')}>
                {t('agg.activate')}
              </button>
            )}
          </>
        }
      >
        {q.isLoading ? (
          <SkeletonRows rows={4} cols={2} />
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} compact />
        ) : v ? (
          <div className="stack">
            <p>
              <VersionStatePill state={v.state} />
            </p>
            <dl className="dl">
              <Row label={t('agg.version.sha')}>
                <span className="mono" style={{ wordBreak: 'break-all' }}>
                  {v.sha256}
                </span>
              </Row>
              <Row label={t('agg.version.author')}>
                <span className="mono">{shortId(v.created_by)}</span> · {dateTime(v.created_at)}
              </Row>
              <Row label={t('agg.version.approver')}>{v.approved_by ? <span className="mono">{shortId(v.approved_by)}</span> : '—'}</Row>
              <Row label={t('agg.versions.col.integrity')}>{v.integrity_ok === false ? t('agg.versions.integrity.ko') : t('agg.versions.integrity.ok')}</Row>
              {v.reviews.length > 0 && (
                <Row label={t('agg.version.reviews')}>
                  <ul style={{ margin: 0, paddingLeft: 16 }}>
                    {v.reviews.map((r, i) => (
                      <li key={i}>
                        {t(`agg.review.${r.decision}`)} · <span className="mono">{shortId(r.reviewer_id)}</span> · {dateTime(r.at)}
                        {r.comment ? ` : ${r.comment}` : ''}
                      </li>
                    ))}
                  </ul>
                </Row>
              )}
            </dl>
            <div className="field">
              <label htmlFor="agg-mode">{t('agg.version.mode')}</label>
              <select id="agg-mode" className="input input-sm" style={{ width: 'auto' }} value={mode} onChange={(e) => setMode(e.target.value as AggregatorMode)} disabled={!editable} aria-describedby="agg-mode-help">
                <option value="integration">{t('agg.mode.integration')}</option>
                <option value="production">{t('agg.mode.production')}</option>
              </select>
              <span id="agg-mode-help" className="muted small">
                {t('agg.version.mode.help')}
              </span>
            </div>
            <div className="field">
              <label htmlFor="agg-descriptor">{t('agg.version.descriptor')}</label>
              <textarea id="agg-descriptor" className="input mono" rows={12} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} readOnly={!editable} aria-invalid={!!jsonError} aria-describedby="agg-descriptor-help" />
              <span id="agg-descriptor-help" className={jsonError ? 'field-err' : 'muted small'}>
                {jsonError ?? (editable ? t('agg.version.descriptor.help') : t('agg.version.readonly'))}
              </span>
            </div>
            {editable && (
              <div>
                <button type="button" className="btn btn-ghost" onClick={onSave} disabled={save.isPending} aria-busy={save.isPending}>
                  {t('agg.version.save')}
                </button>
              </div>
            )}
            {errors.length > 0 && (
              <section aria-labelledby="agg-verrors-title">
                <h3 id="agg-verrors-title" className="card-title" style={{ fontSize: 15, marginBottom: 6 }}>
                  {t('agg.version.errors')}
                </h3>
                <ul className="form-error" style={{ margin: 0 }}>
                  {errors.map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              </section>
            )}
            <DiffList v={v} />
            {rights.write && v.state === 'brouillon' && (
              <p id="agg-submit-help" className="muted small">
                {t('agg.submit.help')}
              </p>
            )}
            {rights.write && v.state === 'soumise' && (
              <>
                <div className="field">
                  <label htmlFor="agg-approve-comment">{t('agg.approve.comment')}</label>
                  <input id="agg-approve-comment" className="input" maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} />
                </div>
                {self && (
                  <p id="agg-self-help" className="muted small">
                    {t('agg.approve.self')}
                  </p>
                )}
              </>
            )}
            <ActionError error={lastError} />
          </div>
        ) : null}
      </Dialog>
      <ReasonDialog
        open={dialog === 'reject'}
        title={t('agg.reject.title', { n: String(number ?? '') })}
        body={t('agg.reject.body')}
        confirmLabel={t('agg.reject')}
        label={t('agg.reject.comment')}
        help={t('agg.reject.help')}
        tooShort={t('agg.reject.short')}
        max={500}
        pending={reject.isPending}
        error={reject.error}
        onConfirm={(c) => reject.mutate(c)}
        onClose={() => (reject.reset(), setDialog(null))}
      />
      <ReasonDialog
        open={dialog === 'activate'}
        title={t('agg.activate.title', { n: String(number ?? '') })}
        body={t('agg.activate.body')}
        confirmLabel={t('agg.activate')}
        label={t('agg.reason')}
        help={t('agg.reason.help')}
        tooShort={t('agg.reason.short')}
        pending={activate.isPending}
        error={activate.error}
        onConfirm={(r) => activate.mutate(r)}
        onClose={() => (activate.reset(), setDialog(null))}
      />
    </>
  );
}

/** Versions de l'agregateur avec leur statut, et le cycle brouillon, soumise, approuvee, active (quatre yeux). */
export default function VersionsCard({ agg, canWrite }: { agg: Aggregator; canWrite: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState<number | null>(null);
  const q = useQuery({ queryKey: ['admin-aggregator', agg.code, 'versions'], queryFn: () => aggApi.versions(agg.code), select: (x) => x.data ?? [] });
  const rows = q.data ?? [];
  const hasOpen = rows.some((v) => OPEN.includes(v.state));
  const create = useMutation({
    mutationFn: () => aggApi.createDraft(agg.code, { id: newId() }),
    onSuccess: (v) => {
      toast(t('agg.version.new.done', { n: String(v.version) }));
      qc.invalidateQueries({ queryKey: ['admin-aggregator', agg.code] });
      qc.invalidateQueries({ queryKey: ['admin-aggregators'] });
      setOpen(v.version);
    },
  });
  return (
    <Card
      id="agg-versions"
      title={t('agg.card.versions')}
      padded
      actions={
        canWrite && !hasOpen ? (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => create.mutate()} disabled={create.isPending} aria-busy={create.isPending}>
            {t('agg.version.new')}
          </button>
        ) : undefined
      }
    >
      {q.isLoading ? (
        <SkeletonRows rows={3} cols={5} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} compact />
      ) : rows.length === 0 ? (
        <EmptyState title={t('agg.versions.empty')} />
      ) : (
        <div className="table-wrap">
          <table className="table table-stack">
            <caption className="sr-only">{t('agg.versions.caption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('agg.versions.col.version')}</th>
                <th scope="col">{t('agg.versions.col.state')}</th>
                <th scope="col">{t('agg.versions.col.mode')}</th>
                <th scope="col">{t('agg.versions.col.date')}</th>
                <th scope="col">
                  <span className="sr-only">{t('agg.col.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((v) => (
                <tr key={v.version}>
                  <td className="num">v{v.version}</td>
                  <td>
                    <VersionStatePill state={v.state} />
                  </td>
                  <td>{v.mode ? tOr(`agg.mode.${v.mode}`, t('agg.mode.unknown')) : '—'}</td>
                  <td className="num">{dateTime(v.created_at)}</td>
                  <td className="right">
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(v.version)} aria-label={t('agg.version.open.label', { n: String(v.version) })}>
                      {t('agg.version.open')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ActionError error={create.error} />
      <VersionDialog agg={agg} number={open} onClose={() => setOpen(null)} />
    </Card>
  );
}
