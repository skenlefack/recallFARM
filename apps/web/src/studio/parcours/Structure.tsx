/**
 * C10 · Vue Structure : derivation (surcharge ou copie) et verrous pour les membres, qui ne peuvent que resserrer (D-17 P-6).
 * L'apport agrege (k >= 5) et les ajustements des membres relevent de WEB-PARC-02 (apps/web/src/org/parcours).
 */
import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { ApiError } from '../../api/client';
import { parcoursApi, type ParamDoc, type ParcoursSummary, type ParcoursVersionView } from '../../api/parcours';
import { useAuth } from '../../admin/auth';
import { EmptyState, ErrorState, SkeletonRows } from '../../components/ui';
import { num } from '../../lib/format';
import { t } from '../../lib/i18n';
import { useDocumentTitle } from '../../pages/public/SiteChrome';
import { StudioShell } from '../StudioShell';
import { labelOf, parcoursRoles } from './model';
import { StatusBadge } from './parts';
import './i18n';
import '../../styles/parcours.css';

const newId = () => crypto.randomUUID();
const CODE = /^[a-z0-9_]{1,50}$/;

function bounds(p: ParamDoc): { lo?: number; hi?: number; def?: number } {
  if (p.type === 'money') {
    const v = Object.values(p.by_currency ?? {})[0];
    return { lo: v?.min, hi: v?.max, def: v?.default };
  }
  return { lo: p.min, hi: p.max, def: typeof p.default === 'number' ? p.default : undefined };
}
const fmt = (n: number | undefined) => (n === undefined ? '—' : num(n, Number.isInteger(n) ? 0 : 2));

function Derive({ globals, orgId, onDone }: { globals: ParcoursSummary[]; orgId: string | null; onDone: (v: ParcoursVersionView) => void }) {
  const [sourceId, setSourceId] = useState(globals[0]?.id ?? '');
  const [mode, setMode] = useState<'surcharge' | 'copie'>('surcharge');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const src = globals.find((g) => g.id === sourceId);
  const copyBad = mode === 'copie' && !CODE.test(code);
  const m = useMutation({
    mutationFn: async () => {
      if (!src) throw new Error('source');
      const detail = await parcoursApi.get(src.id);
      const pub = detail.versions.find((v) => v.status === 'publie');
      if (!pub) throw new ApiError(422, 'PARC-BASE-INCOMPATIBLE', t('parc.org.adapt.none'));
      // la Structure est celle de l'appelant (adhesion admin), jamais une valeur par defaut
      if (!orgId) throw new ApiError(422, 'VALIDATION_ERROR', t('parc.org.denied'));
      return parcoursApi.create({ id: newId(), version_id: newId(), level: 'org', organisation_id: orgId, mode, code: mode === 'surcharge' ? src.code : code, title: src.title, speculation: src.speculation, source_version_id: pub.id });
    },
    onSuccess: onDone,
    onError: (e) => setError(e instanceof ApiError ? e.message : t('parc.ed.saveFailed')),
  });
  if (globals.length === 0) return <p className="pc-muted">{t('parc.org.adapt.none')}</p>;
  return (
    <form
      className="pc-derive"
      onSubmit={(e) => {
        e.preventDefault();
        if (!copyBad) m.mutate();
      }}
    >
      <div className="pc-field">
        <label htmlFor="dv-src">{t('parc.org.adapt.pick')}</label>
        <select id="dv-src" value={sourceId} onChange={(e) => setSourceId(e.target.value)}>
          {globals.map((g) => (
            <option key={g.id} value={g.id}>
              {g.title}
            </option>
          ))}
        </select>
      </div>
      <fieldset className="pc-fs">
        <legend>{t('parc.org.adapt')}</legend>
        {(['surcharge', 'copie'] as const).map((k) => (
          <label key={k} className="pc-radio">
            <input type="radio" name="mode" value={k} checked={mode === k} onChange={() => setMode(k)} />
            <strong>{t(`parc.org.${k}`)}</strong>
            <span className="pc-hint">{t(`parc.org.${k}.help`)}</span>
          </label>
        ))}
      </fieldset>
      {mode === 'copie' && (
        <div className={`pc-field${copyBad && code ? ' pc-bad' : ''}`}>
          <label htmlFor="dv-code">{t('parc.org.code')}</label>
          <input id="dv-code" className="pc-mono" value={code} maxLength={50} onChange={(e) => setCode(e.target.value)} />
          {copyBad && code && <span className="pc-err" role="alert">{t('parc.new.codeBad')}</span>}
        </div>
      )}
      {error && (
        <p className="pc-banner pc-banner-err" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="btn btn-primary" disabled={m.isPending || copyBad || !orgId}>
        {t('parc.org.create')}
      </button>
    </form>
  );
}

/** Verrous de la surcharge en LECTURE (OverlayResolution) : leur edition est dans la vue Structure (WEB-PARC-02, LocksCard). */
export const STRUCTURE_LOCKS_PATH = '/admin/parcours';

function Locks({ summary }: { summary: ParcoursSummary }) {
  const nav = useNavigate();
  const detail = useQuery({ queryKey: ['parcours', summary.id], queryFn: () => parcoursApi.get(summary.id) });
  const mine = detail.data?.versions.find((v) => v.status === 'brouillon') ?? detail.data?.versions[detail.data.versions.length - 1];
  const res = mine?.resolution ?? null;
  const locks = mine?.content.param_locks ?? [];
  const params = (res?.content.params ?? []).filter((p) => p.adjustable);
  if (detail.isLoading) return <SkeletonRows rows={4} cols={4} />;
  if (detail.isError) return <ErrorState error={detail.error} onRetry={() => detail.refetch()} compact />;
  if (!mine) return null;
  return (
    <section className="pc-section" aria-labelledby="org-locks">
      <div className="pc-sec-head">
        <div>
          <h3 id="org-locks">{t('parc.org.locks')}</h3>
          <p className="pc-muted">{t('parc.org.base', { version: mine.version, range: mine.content.base?.version_range ?? '—' })}</p>
          <p className="pc-hint">{t('parc.org.locks.help')}</p>
        </div>
        <div className="pc-sec-actions">
          <StatusBadge status={mine.status} />
          <Link className="btn btn-primary" to={STRUCTURE_LOCKS_PATH}>
            {t('parc.org.locks.edit')}
          </Link>
          <button type="button" className="btn btn-ghost" onClick={() => nav(`/admin/studio/parcours/v/${mine.id}/taches`)}>
            {t('parc.org.open')}
          </button>
        </div>
      </div>
      {res && res.rejected.length > 0 && (
        <div className="pc-banner pc-banner-warn" role="alert">
          <strong>{t('parc.org.rejected')}</strong>
          <ul>
            {res.rejected.map((r) => (
              <li key={r.property}>
                <code>{r.property}</code> · {t(`parc.org.rejected.${r.reason}`)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {params.length === 0 ? (
        <p className="pc-muted">{t('parc.param.empty')}</p>
      ) : (
        <div className="pc-table-wrap">
          <table className="pc-table">
            <caption className="sr-only">{t('parc.org.locks')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('parc.org.col.param')}</th>
                <th scope="col">{t('parc.org.col.platform')}</th>
                <th scope="col">{t('parc.org.col.ours')}</th>
                <th scope="col">{t('parc.org.col.state')}</th>
              </tr>
            </thead>
            <tbody>
              {params.map((p) => {
                const b = bounds(p);
                const lock = locks.find((l) => l.code === p.code);
                const fixed = lock?.adjustable === false;
                const name = (res ? labelOf(res.content, p.label_key) : '') || p.code;
                return (
                  <tr key={p.code}>
                    <td>
                      {name}
                      <span className="pc-code">{p.code}</span>
                    </td>
                    <td className="pc-mono">
                      {fmt(b.lo)} – {fmt(b.hi)} {p.unit ?? ''}
                    </td>
                    <td className="pc-mono">{fixed ? t('parc.org.fixed', { v: fmt(typeof lock.value === 'number' ? lock.value : b.def) }) : lock && (lock.min !== undefined || lock.max !== undefined) ? `${fmt(lock.min ?? b.lo)} – ${fmt(lock.max ?? b.hi)}` : '—'}</td>
                    <td>{fixed ? t('parc.org.locked') : t('parc.org.free')}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function Structure() {
  useDocumentTitle(`${t('parc.org.title')} · Studio RecallFarm`);
  const { me, membership } = useAuth();
  const nav = useNavigate();
  const roles = parcoursRoles(me);
  const orgId = membership?.role === 'admin' ? membership.organisation_id : (me?.memberships.find((m) => m.role === 'admin')?.organisation_id ?? null);
  const q = useQuery({ queryKey: ['parcours-list', '', ''], queryFn: () => parcoursApi.listAll({}), enabled: roles.orgAdmin });
  const [pick, setPick] = useState('');
  const all = q.data ?? [];
  const mine = all.filter((p) => p.level === 'org');
  const globals = all.filter((p) => p.level === 'global' && p.published_version);
  const current = mine.find((p) => p.id === pick) ?? mine[0];

  const navigation = (
    <ul className="tiles pc-nav">
      <li className="span2">
        <Link to="/admin/studio/parcours" className="tile row">
          <span className="tile-label">← {t('parc.nav.back')}</span>
        </Link>
      </li>
      <li className="span2">
        <span className="tile row active" aria-current="page">
          <span className="tile-label">{t('parc.org.title')}</span>
          <span className="tile-count">{mine.length}</span>
        </span>
      </li>
    </ul>
  );

  const main = !roles.orgAdmin ? (
    <EmptyState title={t('parc.list.denied.title')}>{t('parc.org.denied')}</EmptyState>
  ) : q.isLoading ? (
    <SkeletonRows rows={6} cols={4} />
  ) : q.isError ? (
    <ErrorState error={q.error} onRetry={() => q.refetch()} />
  ) : (
    <>
      <div className="studio-title">
        <div>
          <span className="mono muted small">{t('parc.org.sub')}</span>
          <h1>{t('parc.org.title')}</h1>
        </div>
      </div>
      <section className="pc-section" aria-labelledby="org-adapt">
        <h2 id="org-adapt">{t('parc.org.adapt')}</h2>
        <Derive globals={globals} orgId={orgId} onDone={(v) => nav(`/admin/studio/parcours/v/${v.id}/general`)} />
      </section>
      {mine.length === 0 ? (
        <EmptyState title={t('parc.org.empty.title')}>{t('parc.org.empty')}</EmptyState>
      ) : (
        <>
          <ul className="pc-vers" aria-label={t('parc.org.title')}>
            {mine.map((p) => (
              <li key={p.id} aria-current={current?.id === p.id ? 'true' : undefined}>
                <button type="button" className="pc-link" onClick={() => setPick(p.id)}>
                  {p.title}
                </button>{' '}
                <span className="pc-muted">{p.mode === 'surcharge' ? t('parc.list.surcharge') : t(`parc.org.${p.mode === 'copie' ? 'copie' : 'surcharge'}`)}</span>{' '}
                {p.open_version && <StatusBadge status={p.open_version.status} />}
              </li>
            ))}
          </ul>
          {current && current.mode === 'surcharge' && <Locks key={current.id} summary={current} />}
          {current && (
            <section className="pc-section" aria-labelledby="org-compat">
              <h3 id="org-compat">{t('parc.org.compat')}</h3>
              <p className={current.base_incompatible ? 'pc-banner pc-banner-err' : 'pc-ok'} role={current.base_incompatible ? 'alert' : undefined}>
                {current.base_incompatible ? t('parc.org.compat.ko') : t('parc.org.compat.ok')}
              </p>
            </section>
          )}
        </>
      )}
      <p className="pc-hint">
        {t('parc.org.members.note')}
      </p>
    </>
  );
  return <StudioShell navLabel={t('parc.nav.label')} crumbs={<span className="crumb-strong">{t('parc.org.title')}</span>} nav={navigation} main={main} />;
}
