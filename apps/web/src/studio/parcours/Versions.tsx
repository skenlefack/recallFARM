/** C07 · Versions : diff (resume par liste, detail, drapeau « changement sanitaire »), boite « Publier », historique, archiver / revenir / suspendre. */
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { ApiError } from '../../api/client';
import { parcoursApi, type DiffOperation, type ParcoursAction, type ParcoursVersionView, type TransitionRecord, type UpgradeMode } from '../../api/parcours';
import { Dialog, EmptyState, ErrorState, SkeletonRows, useToast } from '../../components/ui';
import { t } from '../../lib/i18n';
import { dateTime } from '../../lib/format';
import { copyOrDownload } from './download';
import { StatusBadge } from './parts';
import { useEditor } from './useDraft';

const short = (h: string) => `${h.slice(0, 4)}…${h.slice(-4)}`;
const newId = () => crypto.randomUUID();

const OP_MARK: Record<DiffOperation['op'], string> = { add: '+', remove: '−', replace: '~', move: '↕' };

function opText(o: DiffOperation): string {
  const v = o.value === undefined ? '' : typeof o.value === 'object' ? (o.value && 'code' in (o.value as object) ? `« ${(o.value as { code: string }).code} »` : JSON.stringify(o.value)) : ` → ${String(o.value)}`;
  return `${o.path.replace(/^\//, '').replace(/\//g, '.')}${v ? ` ${v}` : ''}`;
}

function Diff({ parcoursId, versions }: { parcoursId: string; versions: ParcoursVersionView[] }) {
  const sorted = useMemo(() => [...versions].sort((a, b) => a.created_at.localeCompare(b.created_at)), [versions]);
  const [from, setFrom] = useState(sorted.length > 1 ? sorted[sorted.length - 2].version : '');
  const [to, setTo] = useState(sorted.length ? sorted[sorted.length - 1].version : '');
  const toast = useToast();
  const same = from === to;
  const q = useQuery({ queryKey: ['parcours-diff', parcoursId, from, to], queryFn: () => parcoursApi.diff(parcoursId, from, to), enabled: !!from && !!to && !same });
  if (sorted.length < 2) return null;
  const rows = Object.entries(q.data?.summary ?? {});
  const ops = q.data?.operations ?? [];
  return (
    <section className="pc-section" aria-labelledby="ver-compare">
      <h3 id="ver-compare">{t('parc.ver.compare')}</h3>
      <div className="pc-cmp">
        <div className="pc-field">
          <label htmlFor="cmp-from">{t('parc.ver.from')}</label>
          <select id="cmp-from" value={from} onChange={(e) => setFrom(e.target.value)}>
            {sorted.map((v) => (
              <option key={v.id} value={v.version}>
                {v.version} · {t(`parc.status.${v.status}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="pc-field">
          <label htmlFor="cmp-to">{t('parc.ver.with')}</label>
          <select id="cmp-to" value={to} onChange={(e) => setTo(e.target.value)}>
            {sorted.map((v) => (
              <option key={v.id} value={v.version}>
                {v.version} · {t(`parc.status.${v.status}`)}
              </option>
            ))}
          </select>
        </div>
      </div>
      {same ? (
        <p className="pc-muted" role="status">
          {t('parc.ver.sameVersion')}
        </p>
      ) : q.isLoading ? (
        <SkeletonRows rows={4} cols={4} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} compact />
      ) : q.data ? (
        <>
          {q.data.sanitary_changed && (
            <p className="pc-banner pc-banner-warn" role="status">
              {t('parc.ver.sanitary')} <code>sanitary_changed: true</code>
            </p>
          )}
          {ops.length === 0 ? (
            <p className="pc-muted">{t('parc.ver.noDiff')}</p>
          ) : (
            <>
              <h4>{t('parc.ver.summary')}</h4>
              <table className="pc-table pc-table-sm">
                <thead>
                  <tr>
                    <th scope="col">{t('parc.ver.col.list')}</th>
                    <th scope="col">{t('parc.ver.col.added')}</th>
                    <th scope="col">{t('parc.ver.col.removed')}</th>
                    <th scope="col">{t('parc.ver.col.changed')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(([list, s]) => (
                    <tr key={list}>
                      <th scope="row" className="pc-mono">
                        {list}
                      </th>
                      <td>{s.added?.length ?? 0}</td>
                      <td>{s.removed?.length ?? 0}</td>
                      <td>{s.changed?.length ?? 0}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="pc-sec-head">
                <h4>{t('parc.ver.detail', { n: String(ops.length) })}</h4>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    void copyOrDownload(JSON.stringify(ops, null, 2), 'diff.json', (ok) => toast(t(ok ? 'parc.ver.copied' : 'parc.copy.downloaded'), ok ? 'ok' : 'err'));
                  }}
                >
                  {t('parc.ver.copy')}
                </button>
              </div>
              <ul className="pc-diff">
                {ops.map((o, i) => (
                  <li key={i} className={`pc-op pc-op-${o.op}`}>
                    <span className="pc-op-mark" aria-label={t(`parc.ver.op.${o.op}`)}>
                      {OP_MARK[o.op]}
                    </span>
                    <span className="pc-mono">{opText(o)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      ) : null}
    </section>
  );
}

function ActionDialog({ action, version, onClose, onDone, pickBack }: { action: ParcoursAction; version: ParcoursVersionView; onClose: () => void; onDone: () => void; pickBack?: ParcoursVersionView[] }) {
  const [reason, setReason] = useState('');
  const [target, setTarget] = useState(pickBack?.[0]?.id ?? '');
  const [error, setError] = useState('');
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: () => parcoursApi.transition(version.id, { action, content_hash: version.content_hash, reason, ...(action === 'retour_arriere' ? { to_version_id: target } : {}) }),
    onSuccess: (v) => {
      qc.setQueryData(['parcours-version', version.id], v);
      void qc.invalidateQueries({ queryKey: ['parcours'] });
      onDone();
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : t('parc.ed.saveFailed')),
  });
  const title = action === 'archiver' ? t('parc.ver.archive', { version: version.version }) : action === 'suspendre' ? t('parc.ver.suspend') : action === 'lever_suspension' ? t('parc.ver.unsuspend') : t('parc.ver.back');
  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      size="sm"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t('parc.new.cancel')}
          </button>
          <button type="button" className="btn btn-primary" disabled={reason.trim().length < 10 || m.isPending || (action === 'retour_arriere' && !target)} onClick={() => m.mutate()}>
            {t('parc.ver.confirm')}
          </button>
        </>
      }
    >
      {action === 'retour_arriere' &&
        (pickBack && pickBack.length > 0 ? (
          <div className="pc-field">
            <label htmlFor="back-pick">{t('parc.ver.back.pick')}</label>
            <select id="back-pick" value={target} onChange={(e) => setTarget(e.target.value)}>
              {pickBack.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.version}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <p className="pc-muted">{t('parc.ver.back.none')}</p>
        ))}
      <div className="pc-field">
        <label htmlFor="act-reason">{t('parc.ver.reason')}</label>
        <textarea id="act-reason" rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} data-autofocus />
      </div>
      <p className="pc-hint">{t('parc.ver.other.help')}</p>
      {error && (
        <p className="pc-banner pc-banner-err" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}

const UPGRADES: UpgradeMode[] = ['nouveaux_lots', 'proposee', 'imposee_sanitaire'];

function PublishDialog({ version, sanitary, onClose, onDone }: { version: ParcoursVersionView; sanitary: boolean; onClose: () => void; onDone: () => void }) {
  const [mode, setMode] = useState<UpgradeMode>('nouveaux_lots');
  const [error, setError] = useState('');
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: () => parcoursApi.transition(version.id, { action: 'publier', content_hash: version.content_hash, upgrade: mode }),
    onSuccess: (v) => {
      qc.setQueryData(['parcours-version', version.id], v);
      void qc.invalidateQueries({ queryKey: ['parcours'] });
      onDone();
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : t('parc.ed.saveFailed')),
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('parc.ver.publish', { version: version.version })}
      size="md"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t('parc.ver.publish.cancel')}
          </button>
          <button type="button" className="btn btn-primary" disabled={m.isPending} onClick={() => m.mutate()}>
            {t('parc.ver.publish', { version: version.version })}
          </button>
        </>
      }
    >
      <fieldset className="pc-fs">
        <legend>{t('parc.ver.publish.q')}</legend>
        {UPGRADES.map((u) => {
          const off = u === 'imposee_sanitaire' && !sanitary;
          return (
            <label key={u} className={`pc-radio${off ? ' pc-off' : ''}`}>
              <input type="radio" name="upgrade" value={u} checked={mode === u} disabled={off} onChange={() => setMode(u)} />
              <strong>{t(`parc.ver.publish.${u}`)}</strong>
              <span className="pc-hint">{off ? t('parc.ver.publish.imposee.no') : t(`parc.ver.publish.${u}.help`)}</span>
            </label>
          );
        })}
      </fieldset>
      {error && (
        <p className="pc-banner pc-banner-err" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}

export default function Versions({ family, parcoursId }: { family: ParcoursVersionView[]; parcoursId: string }) {
  const { version } = useEditor();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const [dlg, setDlg] = useState<null | 'publier' | ParcoursAction>(null);
  const can = (a: ParcoursAction) => (version.allowed_actions ?? []).includes(a);
  const versions = family.length ? family : [version];
  const published = versions.find((v) => v.status === 'publie');
  const open = versions.some((v) => ['brouillon', 'en_revision', 'valide'].includes(v.status));
  const newVer = useMutation({
    mutationFn: () => parcoursApi.newVersion(parcoursId, { id: newId() }),
    onSuccess: (v) => {
      void qc.invalidateQueries({ queryKey: ['parcours'] });
      nav(`/admin/studio/parcours/v/${v.id}/taches`);
    },
    onError: (e) => toast(e instanceof ApiError ? e.message : t('parc.ed.saveFailed'), 'err'),
  });
  // diff avec la version publiee, pour savoir si la bascule imposee est possible
  const base = published && published.id !== version.id ? published.version : null;
  const sanitary = useQuery({ queryKey: ['parcours-diff', parcoursId, base, version.version], queryFn: () => parcoursApi.diff(parcoursId, base as string, version.version), enabled: !!base && can('publier') });
  const done = () => {
    setDlg(null);
    toast(t('parc.ver.done'));
  };
  const archived = versions.filter((v) => v.status === 'archive' && v.attestation);
  return (
    <section className="pc-section" aria-labelledby="sec-versions">
      <div className="pc-sec-head">
        <h2 id="sec-versions">{t('parc.ver.title')}</h2>
        <div className="pc-sec-actions">
          {published && !open && (
            <button type="button" className="btn btn-ghost" disabled={newVer.isPending} onClick={() => newVer.mutate()}>
              {t('parc.ver.new', { version: published.version })}
            </button>
          )}
          {open && published && <span className="pc-muted">{t('parc.ver.draftOpen')}</span>}
        </div>
      </div>
      <ul className="pc-vers" aria-label={t('parc.ver.title')}>
        {versions.map((v) => (
          <li key={v.id} aria-current={v.id === version.id ? 'true' : undefined}>
            <button type="button" className="pc-link" onClick={() => nav(`/admin/studio/parcours/v/${v.id}/versions`)}>
              <span className="pc-mono">{v.version}</span>
            </button>{' '}
            <StatusBadge status={v.status} suspended={v.suspended} />
          </li>
        ))}
      </ul>
      <Diff parcoursId={parcoursId} versions={versions} />
      {can('publier') && (
        <div className="pc-publish">
          <button type="button" className="btn btn-primary" onClick={() => setDlg('publier')}>
            {t('parc.ver.publish', { version: version.version })}
          </button>
        </div>
      )}
      <section aria-labelledby="ver-other" className="pc-section">
        <h3 id="ver-other">{t('parc.ver.other')}</h3>
        <div className="pc-row">
          {can('archiver') && (
            <button type="button" className="btn btn-ghost" onClick={() => setDlg('archiver')}>
              {t('parc.ver.archive', { version: version.version })}
            </button>
          )}
          {(can('retour_arriere') || archived.length > 0) && published && (
            <button type="button" className="btn btn-ghost" disabled={!can('retour_arriere')} onClick={() => setDlg('retour_arriere')}>
              {t('parc.ver.back')}
            </button>
          )}
          {can('suspendre') && (
            <button type="button" className="btn btn-danger" onClick={() => setDlg('suspendre')}>
              {t('parc.ver.suspend')}
            </button>
          )}
          {can('lever_suspension') && (
            <button type="button" className="btn btn-ghost" onClick={() => setDlg('lever_suspension')}>
              {t('parc.ver.unsuspend')}
            </button>
          )}
        </div>
        <p className="pc-hint">{t('parc.ver.other.help')}</p>
      </section>
      {dlg === 'publier' && <PublishDialog version={version} sanitary={!!sanitary.data?.sanitary_changed} onClose={() => setDlg(null)} onDone={done} />}
      {dlg && dlg !== 'publier' && <ActionDialog action={dlg} version={version} pickBack={archived} onClose={() => setDlg(null)} onDone={done} />}
    </section>
  );
}

export function History() {
  const { version } = useEditor();
  const q = useQuery({ queryKey: ['parcours-history', version.id, version.content_hash, version.status], queryFn: () => parcoursApi.historyAll(version.id) });
  const rows: TransitionRecord[] = q.data ?? [];
  const exportLog = () => {
    const blob = new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `journal-${version.version}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <section className="pc-section" aria-labelledby="sec-history">
      <div className="pc-sec-head">
        <h2 id="sec-history">{t('parc.ver.history', { version: version.version })}</h2>
        <button type="button" className="btn btn-ghost btn-sm" disabled={rows.length === 0} onClick={exportLog}>
          {t('parc.ver.history.export')}
        </button>
      </div>
      {q.isLoading ? (
        <SkeletonRows rows={4} cols={3} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} compact />
      ) : rows.length === 0 ? (
        <EmptyState title={t('parc.ver.history', { version: version.version })}>{t('parc.ver.history.empty')}</EmptyState>
      ) : (
        <ol className="pc-timeline">
          {rows.map((r) => (
            <li key={r.id}>
              <strong>{t(`parc.ver.action.${r.action}`)}</strong>
              {r.from !== r.to && (
                <span className="pc-muted">
                  {' '}
                  · {r.from ? t(`parc.status.${r.from}`) : '—'} → {t(`parc.status.${r.to}`)}
                </span>
              )}
              <span className="pc-sub">{t('parc.ver.history.by', { who: r.actor_name ?? t('parc.ed.authorOther'), when: dateTime(r.at) })}</span>
              {r.reason && <span className="pc-sub">« {r.reason} »</span>}
              <span className="pc-sub pc-mono">{t('parc.ver.history.hash', { hash: short(r.content_hash_after) })}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
