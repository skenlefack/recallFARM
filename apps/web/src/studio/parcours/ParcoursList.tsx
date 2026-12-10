/** C01 · Liste des parcours : recherche, filtres specualtion / statut / portee, « seulement a valider », badges et alertes. */
import { useMemo, useState } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ApiError } from '../../api/client';
import { parcoursApi, type CreateParcoursDto, type ParcoursStatus, type ParcoursSummary } from '../../api/parcours';
import { useAuth } from '../../admin/auth';
import { Dialog, EmptyState, ErrorState, SkeletonRows, useToast } from '../../components/ui';
import { dateShort } from '../../lib/format';
import { t } from '../../lib/i18n';
import { useDocumentTitle } from '../../pages/public/SiteChrome';
import { StudioShell } from '../StudioShell';
import { parcoursRoles } from './model';
import { StatusBadge, ToValidate } from './parts';
import './i18n';
import '../../styles/parcours.css';

const STATUSES: (ParcoursStatus | 'suspendu')[] = ['brouillon', 'en_revision', 'valide', 'publie', 'archive', 'suspendu'];
const pretty = (code: string) => code.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const newId = () => crypto.randomUUID();
const CODE = /^[a-z0-9_]{1,50}$/;

function skeletonDoc(code: string, speculation: string): CreateParcoursDto['content'] {
  const year = new Date().getFullYear();
  return {
    kind: 'parcours',
    code,
    version: '0.1.0',
    level: 'global',
    speculation,
    title_key: 'parcours.titre',
    duration_days: 30,
    phases: [{ code: 'phase_1', from_day: 0, to_day: 29, label_key: 'phase.phase_1', sources: ['a_preciser'] }],
    sources: [{ code: 'a_preciser', kind: 'autre', title: t('parc.new.srcTitle'), publisher: t('parc.src.unknownPublisher'), year }],
    i18n: { fr: { 'phase.phase_1': t('parc.new.phase1') } },
  };
}

function NewDialog({ onClose, onCreated, duplicateOf }: { onClose: () => void; onCreated: (versionId: string) => void; duplicateOf?: ParcoursSummary }) {
  const [code, setCode] = useState('');
  const [title, setTitle] = useState(duplicateOf ? t('parc.new.duplicateOf', { name: duplicateOf.title }) : '');
  const [spec, setSpec] = useState(duplicateOf?.speculation ?? '');
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState('');
  const qc = useQueryClient();
  const codeBad = !CODE.test(code);
  const titleBad = title.trim().length < 3 || title.length > 200;
  const specBad = !CODE.test(spec);
  const m = useMutation({
    mutationFn: async () => {
      const base: CreateParcoursDto = { id: newId(), version_id: newId(), level: 'global', mode: 'nouveau', code, title: title.trim(), speculation: spec };
      if (!duplicateOf) return parcoursApi.create({ ...base, content: skeletonDoc(code, spec) });
      const src = await parcoursApi.get(duplicateOf.id);
      const from = src.versions[src.versions.length - 1];
      return parcoursApi.create({ ...base, mode: 'duplication', source_version_id: from.id });
    },
    onSuccess: (v) => {
      void qc.invalidateQueries({ queryKey: ['parcours-list'] });
      onCreated(v.id);
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : t('parc.ed.saveFailed')),
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={duplicateOf ? t('parc.new.duplicate') : t('parc.new.title')}
      size="sm"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t('parc.new.cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={m.isPending}
            onClick={() => {
              setTouched(true);
              if (!codeBad && !titleBad && !specBad) m.mutate();
            }}
          >
            {t('parc.new.create')}
          </button>
        </>
      }
    >
      <div className="pc-form">
        <div className={`pc-field${touched && codeBad ? ' pc-bad' : ''}`}>
          <label htmlFor="np-code">{t('parc.new.code')}</label>
          <input id="np-code" className="pc-mono" value={code} maxLength={50} data-autofocus aria-invalid={touched && codeBad} onChange={(e) => setCode(e.target.value)} />
          {touched && codeBad && <span className="pc-err" role="alert">{t('parc.new.codeBad')}</span>}
        </div>
        <div className={`pc-field${touched && titleBad ? ' pc-bad' : ''}`}>
          <label htmlFor="np-title">{t('parc.new.titleField')}</label>
          <input id="np-title" value={title} maxLength={200} aria-invalid={touched && titleBad} onChange={(e) => setTitle(e.target.value)} />
          {touched && titleBad && <span className="pc-err" role="alert">{t('parc.new.titleBad')}</span>}
        </div>
        <div className={`pc-field${touched && specBad ? ' pc-bad' : ''}`}>
          <label htmlFor="np-spec">{t('parc.new.speculation')}</label>
          <input id="np-spec" className="pc-mono" value={spec} maxLength={50} aria-invalid={touched && specBad} onChange={(e) => setSpec(e.target.value)} />
          {touched && specBad && <span className="pc-err" role="alert">{t('parc.new.codeBad')}</span>}
        </div>
        {error && (
          <p className="pc-banner pc-banner-err" role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

export default function ParcoursList() {
  useDocumentTitle(`${t('parc.list.title')} · Studio RecallFarm`);
  const { me } = useAuth();
  const roles = parcoursRoles(me);
  const nav = useNavigate();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const spec = params.get('spec') ?? '';
  const status = params.get('statut') ?? '';
  const level = params.get('portee') ?? '';
  const [search, setSearch] = useState('');
  const onlyTv = params.get('avalider') === '1';
  const [creating, setCreating] = useState(false);
  const [dup, setDup] = useState<ParcoursSummary | undefined>();

  const apiStatus = status && status !== 'suspendu' ? (status as ParcoursStatus) : undefined;
  const q = useQuery({
    queryKey: ['parcours-list', level, apiStatus ?? ''],
    queryFn: () => parcoursApi.listAll({ ...(level ? { level: level as 'global' | 'org' } : {}), ...(apiStatus ? { status: apiStatus } : {}) }),
  });
  const all = useMemo(() => q.data ?? [], [q.data]);
  // le nombre de points « a valider » n'est pas dans la liste : lu sur la version ouverte (une requete par parcours en cours)
  const openOnes = useMemo(() => all.filter((p) => p.open_version && (p.open_version.status === 'brouillon' || p.open_version.status === 'en_revision')), [all]);
  const versions = useQueries({ queries: openOnes.map((p) => ({ queryKey: ['parcours-version', p.open_version?.id], queryFn: () => parcoursApi.version(p.open_version?.id as string), staleTime: 30_000 })) });
  const markers = new Map<string, number>();
  openOnes.forEach((p, i) => {
    const d = versions[i]?.data;
    if (d) markers.set(p.id, d.markers);
  });

  const specs = [...new Set(all.map((p) => p.speculation))].sort();
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v);
    else n.delete(k);
    setParams(n, { replace: true });
  };
  const needle = search.trim().toLowerCase();
  const rows = all
    .filter((p) => !spec || p.speculation === spec)
    .filter((p) => status !== 'suspendu' || p.suspended)
    .filter((p) => !needle || p.title.toLowerCase().includes(needle) || p.code.includes(needle))
    .filter((p) => !onlyTv || (markers.get(p.id) ?? 0) > 0);
  const inReview = all.filter((p) => p.open_version?.status === 'en_revision');
  const suspended = all.filter((p) => p.suspended);
  const incompatible = all.filter((p) => p.base_incompatible);
  const filtered = !!(spec || status || level || needle || onlyTv);

  const navigation = (
    <ul className="tiles pc-nav">
      <li className="span2">
        <Link to="/admin/studio/parcours" className="tile row active" aria-current="page">
          <span className="tile-label">{t('parc.list.title')}</span>
          {q.data && <span className="tile-count">{all.length}</span>}
        </Link>
      </li>
      {roles.orgAdmin && (
        <li className="span2">
          <Link to="/admin/studio/parcours/structure" className="tile row">
            <span className="tile-label">{t('parc.nav.structure')}</span>
          </Link>
        </li>
      )}
      <li className="span2">
        <Link to="/admin/studio/packs" className="tile row">
          <span className="tile-label">{t('parc.nav.packs')}</span>
        </Link>
      </li>
    </ul>
  );

  const main = (
    <>
      <div className="studio-title">
        <div>
          <span className="mono muted small">{t('parc.studio')}</span>
          <h1>{t('parc.list.title')}</h1>
        </div>
        <div className="pc-sec-actions">
          {q.data && <span className="pc-muted">{t('parc.list.count', { n: String(all.length) })}</span>}
          {roles.author && (
            <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
              + {t('parc.list.new')}
            </button>
          )}
        </div>
      </div>

      {inReview.length > 0 && (
        <p className="pc-banner pc-banner-warn" role="alert">
          {inReview.length === 1 ? t('parc.list.alert.review.one', { names: inReview.map((p) => `${p.title} ${p.open_version?.version}`).join(', ') }) : t('parc.list.alert.review', { n: String(inReview.length), names: inReview.map((p) => `${p.title} ${p.open_version?.version}`).join(', ') })}
        </p>
      )}
      {suspended.map((p) => (
        <p key={p.id} className="pc-banner pc-banner-err" role="alert">
          {t('parc.list.alert.suspended', { name: `${p.title} ${p.published_version ?? ''}`.trim() })}
        </p>
      ))}
      {incompatible.map((p) => (
        <p key={p.id} className="pc-banner pc-banner-warn" role="alert">
          {t('parc.list.alert.incompatible', { name: p.title })}
        </p>
      ))}

      <div className="pc-toolbar" role="search">
        <div className="pc-field pc-grow">
          <label htmlFor="pl-search" className="sr-only">
            {t('parc.list.search')}
          </label>
          <input id="pl-search" type="search" placeholder={t('parc.list.search')} value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <label className="pc-opt">
          <input type="checkbox" checked={onlyTv} onChange={(e) => set('avalider', e.target.checked ? '1' : '')} />
          {t('parc.list.onlyToValidate')}
        </label>
        <div className="pc-field">
          <label htmlFor="pl-spec">{t('parc.list.filter.speculation')}</label>
          <select id="pl-spec" value={spec} onChange={(e) => set('spec', e.target.value)}>
            <option value="">{t('parc.list.all')}</option>
            {specs.map((s) => (
              <option key={s} value={s}>
                {pretty(s)}
              </option>
            ))}
          </select>
        </div>
        <div className="pc-field">
          <label htmlFor="pl-status">{t('parc.list.filter.status')}</label>
          <select id="pl-status" value={status} onChange={(e) => set('statut', e.target.value)}>
            <option value="">{t('parc.list.allM')}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`parc.status.${s}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="pc-field">
          <label htmlFor="pl-level">{t('parc.list.filter.level')}</label>
          <select id="pl-level" value={level} onChange={(e) => set('portee', e.target.value)}>
            <option value="">{t('parc.list.all')}</option>
            <option value="global">{t('parc.list.level.global')}</option>
            <option value="org">{t('parc.list.level.org')}</option>
          </select>
        </div>
      </div>

      {q.isLoading ? (
        <div role="status" aria-label={t('parc.list.loading')}>
          <SkeletonRows rows={7} cols={6} />
        </div>
      ) : q.isError ? (
        q.error instanceof ApiError && q.error.status === 403 ? (
          <EmptyState title={t('parc.list.denied.title')}>{t('parc.list.denied')}</EmptyState>
        ) : (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        )
      ) : rows.length === 0 ? (
        filtered ? (
          <EmptyState
            title={t('parc.list.empty.filters')}
            action={
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setSearch('');
                  setParams({}, { replace: true });
                }}
              >
                {t('parc.list.empty.clear')}
              </button>
            }
          >
            {' '}
          </EmptyState>
        ) : (
          <EmptyState title={t('parc.list.empty.studio.title')}>{t('parc.list.empty.studio')}</EmptyState>
        )
      ) : (
        <div className="pc-table-wrap">
          <table className="pc-table">
            <caption className="sr-only">{t('parc.list.caption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('parc.list.col.parcours')}</th>
                <th scope="col">{t('parc.list.col.speculation')}</th>
                <th scope="col">{t('parc.list.col.level')}</th>
                <th scope="col">{t('parc.list.col.published')}</th>
                <th scope="col">{t('parc.list.col.open')}</th>
                <th scope="col">{t('parc.list.col.toValidate')}</th>
                <th scope="col">{t('parc.list.col.updated')}</th>
                <th scope="col">
                  <span className="sr-only">{t('parc.task.col.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const n = markers.get(p.id);
                const ov = p.open_version;
                return (
                  <tr key={p.id}>
                    <td>
                      <Link className="pc-link" to={`/admin/studio/parcours/p/${p.id}`} aria-label={t('parc.list.open.label', { name: p.title })}>
                        {p.title}
                      </Link>
                      <span className="pc-code">{p.code}</span>
                    </td>
                    <td>{pretty(p.speculation)}</td>
                    <td>
                      {p.level === 'global' ? t('parc.list.level.global') : t('parc.list.level.org')}
                      {p.mode === 'surcharge' && <span className="pc-sub">{t('parc.list.surcharge')}</span>}
                    </td>
                    <td className="pc-mono">{p.published_version ?? '—'}</td>
                    <td>
                      {ov ? (
                        <>
                          <span className="pc-mono">{ov.version}</span> · <StatusBadge status={ov.status} />
                        </>
                      ) : p.published_version ? (
                        <StatusBadge status="publie" suspended={p.suspended} />
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>{n ? <ToValidate n={n} /> : ov?.status === 'valide' ? t('parc.list.readyToPublish') : '—'}</td>
                    <td>{dateShort(p.updated_at, false)}</td>
                    <td>
                      {roles.author && p.level === 'global' && (
                        <button type="button" className="btn btn-ghost btn-sm" aria-label={`${t('parc.new.duplicate')} : ${p.title}`} onClick={() => setDup(p)}>
                          {t('parc.new.duplicate')}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <ul className="pc-legend" aria-label={t('parc.list.title')}>
        {(['brouillon', 'en_revision', 'valide', 'publie', 'archive', 'suspendu'] as const).map((s) => (
          <li key={s}>
            <StatusBadge status={s === 'suspendu' ? 'publie' : s} suspended={s === 'suspendu'} /> <span className="pc-muted">{t(`parc.status.hint.${s}`)}</span>
          </li>
        ))}
      </ul>
      <p className="footnote">{t('parc.list.legend')}</p>
      {(creating || dup) && (
        <NewDialog
          duplicateOf={dup}
          onClose={() => {
            setCreating(false);
            setDup(undefined);
          }}
          onCreated={(id) => {
            setCreating(false);
            setDup(undefined);
            toast(t('parc.new.create'));
            nav(`/admin/studio/parcours/v/${id}/general`);
          }}
        />
      )}
    </>
  );

  return <StudioShell navLabel={t('parc.nav.label')} crumbs={<span className="crumb-strong">{t('parc.list.title')}</span>} nav={navigation} main={main} />;
}
