/**
 * C10 · Vue Structure : derivation (surcharge ou copie) et verrous pour les membres, qui ne peuvent que resserrer (D-17 P-6).
 * L'apport agrege (k >= 5) et les ajustements des membres relevent de WEB-PARC-02 (apps/web/src/org/parcours).
 */
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { ApiError } from '../../api/client';
import { parcoursApi, type ParamDoc, type ParamLock, type ParcoursSummary, type ParcoursVersionView } from '../../api/parcours';
import { useAuth } from '../../admin/auth';
import { EmptyState, ErrorState, SkeletonRows, useToast } from '../../components/ui';
import { num } from '../../lib/format';
import { t } from '../../lib/i18n';
import { useDocumentTitle } from '../../pages/public/SiteChrome';
import { StudioShell } from '../StudioShell';
import { labelOf, lockViolations, parcoursRoles } from './model';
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

function Derive({ globals, onDone }: { globals: ParcoursSummary[]; onDone: (v: ParcoursVersionView) => void }) {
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
      return parcoursApi.create({ id: newId(), version_id: newId(), level: 'org', mode, code: mode === 'surcharge' ? src.code : code, title: src.title, speculation: src.speculation, source_version_id: pub.id });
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
      <button type="submit" className="btn btn-primary" disabled={m.isPending || copyBad}>
        {t('parc.org.create')}
      </button>
    </form>
  );
}

function Locks({ summary }: { summary: ParcoursSummary }) {
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const detail = useQuery({ queryKey: ['parcours', summary.id], queryFn: () => parcoursApi.get(summary.id) });
  const mine = detail.data?.versions.find((v) => v.status === 'brouillon') ?? detail.data?.versions[detail.data.versions.length - 1];
  const baseCode = mine?.content.base?.code;
  const list = useQuery({ queryKey: ['parcours-list', 'global', ''], queryFn: () => parcoursApi.list({ level: 'global' }), enabled: !!baseCode });
  const baseSummary = list.data?.data.find((g) => g.code === baseCode);
  const baseDetail = useQuery({ queryKey: ['parcours', baseSummary?.id], queryFn: () => parcoursApi.get(baseSummary?.id as string), enabled: !!baseSummary });
  const basePub = baseDetail.data?.versions.find((v) => v.status === 'publie');
  const [draft, setDraft] = useState<ParamLock[] | null>(null);
  const locks = useMemo(() => draft ?? mine?.content.param_locks ?? [], [draft, mine]);
  const params = (basePub?.content.params ?? []).filter((p) => p.adjustable);
  const violations = useMemo(() => lockViolations(basePub?.content.params ?? [], locks), [basePub, locks]);
  const editable = mine?.status === 'brouillon';

  const save = useMutation({
    mutationFn: () => parcoursApi.patch((mine as ParcoursVersionView).id, { content: { ...(mine as ParcoursVersionView).content, param_locks: locks }, expected_content_hash: (mine as ParcoursVersionView).content_hash }),
    onSuccess: (v) => {
      qc.setQueryData(['parcours-version', v.id], v);
      void qc.invalidateQueries({ queryKey: ['parcours', summary.id] });
      setDraft(null);
      toast(t('parc.org.locks.saved'));
    },
    onError: (e) => toast(e instanceof ApiError ? e.message : t('parc.ed.saveFailed'), 'err'),
  });
  const draftNew = useMutation({
    mutationFn: () => parcoursApi.newVersion(summary.id, { id: newId() }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['parcours', summary.id] }),
  });

  if (detail.isLoading || (baseCode && (list.isLoading || baseDetail.isLoading))) return <SkeletonRows rows={4} cols={4} />;
  if (detail.isError) return <ErrorState error={detail.error} onRetry={() => detail.refetch()} compact />;
  if (!mine) return null;
  const setLock = (code: string, part: Partial<ParamLock> | null) => {
    const rest = locks.filter((l) => l.code !== code);
    const cur = locks.find((l) => l.code === code);
    if (part === null) return setDraft(rest);
    const next = { ...cur, ...part, code } as ParamLock;
    setDraft([...rest, next]);
  };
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
          {!editable && (
            <button type="button" className="btn btn-ghost" disabled={draftNew.isPending} onClick={() => draftNew.mutate()}>
              {t('parc.ver.new', { version: mine.version })}
            </button>
          )}
          <button type="button" className="btn btn-primary" disabled={!editable || violations.length > 0 || save.isPending || draft === null} onClick={() => save.mutate()}>
            {t('parc.org.locks.save')}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => nav(`/admin/studio/parcours/v/${mine.id}/parametres`)}>
            {t('parc.org.open')}
          </button>
        </div>
      </div>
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
                const name = (basePub ? labelOf(basePub.content, p.label_key) : '') || p.code;
                const viol = violations.find((v) => v.code === p.code);
                return (
                  <tr key={p.code}>
                    <td>
                      {name}
                      <span className="pc-code">{p.code}</span>
                    </td>
                    <td className="pc-mono">
                      {fmt(b.lo)} – {fmt(b.hi)} {p.unit ?? ''}
                    </td>
                    <td>
                      {fixed ? (
                        <span className="pc-mono">{t('parc.org.fixed', { v: fmt(typeof lock.value === 'number' ? lock.value : b.def) })}</span>
                      ) : (
                        <div className="pc-pair">
                          <input type="number" step="any" aria-label={t('parc.org.min', { name })} disabled={!editable} value={lock?.min ?? ''} placeholder={fmt(b.lo)} onChange={(e) => setLock(p.code, e.target.value === '' ? { min: undefined } : { min: Number(e.target.value) })} />
                          <span aria-hidden="true">–</span>
                          <input type="number" step="any" aria-label={t('parc.org.max', { name })} disabled={!editable} value={lock?.max ?? ''} placeholder={fmt(b.hi)} onChange={(e) => setLock(p.code, e.target.value === '' ? { max: undefined } : { max: Number(e.target.value) })} />
                        </div>
                      )}
                      {viol && (
                        <span className="pc-err" role="alert">
                          {t('parc.org.tighten', { value: fmt(viol.reason === 'hors_bornes' ? ((lock?.max ?? 0) > (b.hi ?? Infinity) ? lock?.max : lock?.min) : undefined), bound: fmt((lock?.max ?? 0) > (b.hi ?? Infinity) ? b.hi : b.lo) })}
                        </span>
                      )}
                    </td>
                    <td>
                      <label className="pc-opt">
                        <input type="checkbox" disabled={!editable} checked={fixed} aria-label={t('parc.org.lock', { name })} onChange={(e) => (e.target.checked ? setLock(p.code, { adjustable: false, value: b.def, min: undefined, max: undefined }) : setLock(p.code, null))} />
                        {fixed ? t('parc.org.locked') : t('parc.org.free')}
                      </label>
                    </td>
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
  const { me } = useAuth();
  const nav = useNavigate();
  const roles = parcoursRoles(me);
  const q = useQuery({ queryKey: ['parcours-list', '', ''], queryFn: () => parcoursApi.list({}), enabled: roles.orgAdmin });
  const [pick, setPick] = useState('');
  const all = q.data?.data ?? [];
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
        <Derive globals={globals} onDone={(v) => nav(`/admin/studio/parcours/v/${v.id}/parametres`)} />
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
