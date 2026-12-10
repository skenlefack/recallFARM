/** Espace d'un parcours : en-tete, navigation par sections et outils, editeur de la section ou outil (relecture, versions, historique, simulation). */
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, NavLink, useNavigate, useParams } from 'react-router';
import { ApiError } from '../../api/client';
import { parcoursApi, type Issue, type ParcoursVersionView, type ValidationResult } from '../../api/parcours';
import { useAuth } from '../../admin/auth';
import { Dialog, ErrorState, SkeletonRows, useToast } from '../../components/ui';
import { dateShort } from '../../lib/format';
import { t } from '../../lib/i18n';
import { useDocumentTitle } from '../../pages/public/SiteChrome';
import { StudioShell } from '../StudioShell';
import { canEditVersion, labelOf, sectionCounts, SECTIONS, type SectionKey } from './model';
import { DraftProvider, useDraft, useEditor } from './useDraft';
import { copyOrDownload } from './download';
import { StatusBadge, ToValidate } from './parts';
import General from './sections/General';
import Phases from './sections/Phases';
import Tasks from './sections/Tasks';
import { Biosecurity, Feeding, Sanitary } from './sections/Care';
import { Alerts, Kpis, Norms } from './sections/Standards';
import { Budget, Params } from './sections/ParamsBudget';
import Sources from './sections/Sources';
import Review from './Review';
import Versions, { History } from './Versions';
import Simulation from './Simulation';
import './i18n';
import '../../styles/parcours.css';

export const TOOLS = ['relecture', 'versions', 'historique', 'simulation'] as const;
type Tool = (typeof TOOLS)[number];
const isTool = (s: string): s is Tool => (TOOLS as readonly string[]).includes(s);
const isSection = (s: string): s is SectionKey => (SECTIONS as readonly string[]).includes(s);

const SECTION_VIEW: Record<SectionKey, () => JSX.Element> = {
  general: General,
  phases: Phases,
  taches: Tasks,
  sanitaire: Sanitary,
  alimentation: Feeding,
  biosecurite: Biosecurity,
  normes: Norms,
  seuils: Alerts,
  objectifs: Kpis,
  budget: Budget,
  parametres: Params,
  sources: Sources,
};

/** /admin/studio/parcours/p/:parcoursId → la version ouverte (sinon la publiee, sinon la plus recente). */
export function OpenParcours() {
  const { parcoursId = '' } = useParams();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['parcours', parcoursId], queryFn: () => parcoursApi.get(parcoursId) });
  useEffect(() => {
    if (!q.data) return;
    const vs = q.data.versions;
    const open = vs.find((v) => v.status === 'brouillon' || v.status === 'en_revision' || v.status === 'valide') ?? vs.find((v) => v.status === 'publie') ?? vs[vs.length - 1];
    if (open) navigate(`/admin/studio/parcours/v/${open.id}/${open.status === 'en_revision' ? 'relecture' : 'taches'}`, { replace: true });
  }, [q.data, navigate]);
  return <StudioShell navLabel={t('parc.nav.label')} crumbs={<span>{t('parc.list.title')}</span>} nav={null} main={q.isError ? <NotFound error={q.error} onRetry={() => q.refetch()} /> : <SkeletonRows rows={6} cols={4} />} />;
}

function NotFound({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (error instanceof ApiError && error.status === 404)
    return (
      <div className="pc-section" role="alert">
        <h1>{t('parc.ed.notFound.title')}</h1>
        <p>{t('parc.ed.notFound')}</p>
        <Link className="btn btn-primary" to="/admin/studio/parcours">
          {t('parc.ed.back')}
        </Link>
      </div>
    );
  return <ErrorState error={error} onRetry={onRetry} />;
}

function SaveStatus() {
  const { save, retry, reload, localCopy } = useEditor();
  const [, tick] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const toast = useToast();
  useEffect(() => {
    const i = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(i);
  }, []);
  const reloadDialog = confirm && (
    <Dialog
      open
      onClose={() => setConfirm(false)}
      title={t('parc.ed.reload.title')}
      size="sm"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={() => setConfirm(false)}>
            {t('parc.ed.reload.keep')}
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => {
              setConfirm(false);
              reload();
            }}
          >
            {t('parc.ed.reload.go')}
          </button>
        </>
      }
    >
      <p>{t('parc.ed.reload.body')}</p>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        onClick={() => {
          void copyOrDownload(localCopy(), 'brouillon.json', (ok) => toast(t(ok ? 'parc.ed.reload.copied' : 'parc.copy.downloaded'), ok ? 'ok' : 'err'));
        }}
      >
        {t('parc.ed.reload.copy')}
      </button>
    </Dialog>
  );
  if (save.kind === 'conflict')
    return (
      <span className="pc-save pc-save-bad" role="alert">
        {t('parc.ed.conflict')}{' '}
        <button type="button" className="pc-link" onClick={() => setConfirm(true)}>
          {t('parc.ed.conflict.see')}
        </button>
        {reloadDialog}
      </span>
    );
  if (save.kind === 'failed')
    return (
      <span className="pc-save pc-save-bad" role="alert">
        {t('parc.ed.saveFailed')} {save.message}{' '}
        <button type="button" className="pc-link" onClick={retry}>
          {t('parc.ed.retry')}
        </button>
        {save.status === 413 || save.status === 422 ? (
          <>
            {' '}
            <button type="button" className="pc-link" onClick={() => setConfirm(true)}>
              {t('parc.ed.reload.action')}
            </button>
          </>
        ) : null}
        {reloadDialog}
      </span>
    );
  if (save.kind === 'saving') return <span className="pc-save" role="status">{t('parc.ed.saving')}</span>;
  if (save.kind === 'dirty') return <span className="pc-save" role="status">{t('parc.ed.dirty')}</span>;
  const min = Math.floor((Date.now() - save.at) / 60_000);
  return <span className="pc-save" role="status">{min < 1 ? t('parc.ed.saved') : min < 60 ? t('parc.ed.savedAgo', { n: String(min) }) : t('parc.ed.savedSince', { d: dateShort(new Date(save.at).toISOString(), false) })}</span>;
}

function IssuesBanner({ issues, onClose }: { issues: Issue[]; onClose?: () => void }) {
  if (issues.length === 0) return null;
  return (
    <div className="pc-banner pc-banner-err" role="alert">
      <strong>{t('parc.ed.issues.title')}</strong>
      <ul>
        {issues.map((i) => (
          <li key={`${i.path}:${i.code}`}>
            {i.message} <code>{i.path} · {i.code}</code>
          </li>
        ))}
      </ul>
      {onClose && (
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
          ×
        </button>
      )}
    </div>
  );
}

function Header({ parcoursTitle }: { parcoursTitle: string }) {
  const { version, doc, readOnly, flush, setIssues, issues } = useEditor();
  const { me } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [check, setCheck] = useState<ValidationResult | null>(null);
  const [err, setErr] = useState<string>('');
  const validate = useMutation({
    mutationFn: async () => {
      await flush(); // rejette si le brouillon n'est pas enregistre : on ne controle pas une ancienne version
      return parcoursApi.validate(version.id);
    },
    onError: (e) => setErr(e instanceof ApiError ? e.message : t('parc.ed.flushFailed')),
    onSuccess: (r) => {
      setCheck(r);
      setIssues(r.errors);
    },
  });
  const submit = useMutation({
    mutationFn: async () => {
      const saved = await flush(); // rejette si non enregistre : jamais de soumission sur une empreinte perimee
      return parcoursApi.transition(version.id, { action: 'soumettre', content_hash: saved.content_hash });
    },
    onSuccess: () => {
      toast(t('parc.ed.submitted'));
      navigate(`/admin/studio/parcours/v/${version.id}/relecture`);
    },
    onError: (e) => {
      if (e instanceof ApiError) {
        const found = e.details?.issues as Issue[] | undefined;
        if (found) setIssues(found);
        setErr(e.message);
      } else setErr(t('parc.ed.flushFailed'));
    },
  });
  const canSubmit = (version.allowed_actions ?? []).includes('soumettre');
  const scope = doc.level === 'global' ? t('parc.list.level.global').toLowerCase() : t('parc.list.level.org').toLowerCase();
  const total = version.markers;
  return (
    <header className="pc-head">
      <p className="pc-meta mono">
        {t('parc.ed.meta', { scope, spec: doc.speculation ? doc.speculation.replace(/_/g, ' ') : '—', subject: doc.subject ? t(`entity.type.${doc.subject.type}`) : '—', days: String(doc.duration_days ?? '—') })}
        {doc.derived_from ? ` · ${t('parc.ed.meta.derived', { version: doc.derived_from.version })}` : ''}
      </p>
      <h1>{parcoursTitle}</h1>
      <div className="pc-head-row">
        <StatusBadge status={version.status} suspended={version.suspended} />
        <span className="pc-ver mono">{version.version}</span>
        {total > 0 && <ToValidate n={total} />}
        <span className="pc-muted">{t('parc.ed.author', { name: version.author_id && version.author_id === me?.id ? me.name : t('parc.ed.authorOther') })}</span>
        <SaveStatus />
        <span className="pc-grow" />
        <button type="button" className="btn btn-ghost" onClick={() => validate.mutate()} disabled={validate.isPending}>
          {t('parc.ed.check')}
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => navigate(`/admin/studio/parcours/v/${version.id}/simulation`)}>
          {t('parc.ed.simulate')}
        </button>
        {canSubmit && (
          <button type="button" className="btn btn-primary" onClick={() => submit.mutate()} disabled={submit.isPending}>
            {t('parc.ed.submit')}
          </button>
        )}
      </div>
      {readOnly && (
        <p className="pc-banner pc-banner-info" role="status">
          {t('parc.ed.readonly', { why: version.status !== 'brouillon' ? t('parc.ed.readonly.status', { status: t(`parc.status.${version.status}`).toLowerCase() }) : t('parc.ed.readonly.role') })}
        </p>
      )}
      {check && (
        <p className={`pc-banner ${check.valid ? 'pc-banner-ok' : 'pc-banner-err'}`} role="status">
          {check.valid ? t('parc.ed.check.ok') : t('parc.ed.check.errors', { n: String(check.errors.length) })}
          {check.warnings.length > 0 ? ` · ${t('parc.ed.check.warnings', { n: String(check.warnings.length) })}` : ''}
        </p>
      )}
      {err && (
        <p className="pc-banner pc-banner-err" role="alert">
          {err}
        </p>
      )}
      <IssuesBanner issues={issues} onClose={() => setIssues([])} />
    </header>
  );
}

export default function ParcoursWorkspace() {
  const { versionId = '', section = 'taches' } = useParams();
  const { me } = useAuth();
  const [panelEl, setPanelEl] = useState<HTMLElement | null>(null);
  const { query, draft } = useDraft(versionId, (v) => canEditVersion(v, me), panelEl);
  const parcoursId = query.data?.parcours_id;
  const family = useQuery({ queryKey: ['parcours', parcoursId], queryFn: () => parcoursApi.get(parcoursId as string), enabled: !!parcoursId });
  const title = draft ? labelOf(draft.doc, draft.doc.title_key) || family.data?.parcours.title || draft.doc.code : '';
  useDocumentTitle(`${title || t('parc.list.title')} · Studio RecallFarm`);
  const counts = useMemo(() => (draft ? sectionCounts(draft.doc) : null), [draft]);

  const tool = isTool(section) ? section : null;
  const sec: SectionKey = isSection(section) ? section : 'taches';
  const base = `/admin/studio/parcours/v/${versionId}`;

  if (query.isLoading)
    return <StudioShell navLabel={t('parc.nav.label')} crumbs={<span>{t('parc.list.title')}</span>} nav={null} main={<div role="status" aria-label={t('parc.ed.loading')}><SkeletonRows rows={8} cols={5} /></div>} />;
  if (query.isError || !draft)
    return <StudioShell navLabel={t('parc.nav.label')} crumbs={<Link to="/admin/studio/parcours">{t('parc.list.title')}</Link>} nav={null} main={<NotFound error={query.error} onRetry={() => query.refetch()} />} />;

  const v: ParcoursVersionView = draft.version;
  const nav = (
    <>
      <Link to="/admin/studio/parcours" className="tile row pc-back">
        <span className="tile-label">← {t('parc.nav.back')}</span>
      </Link>
      <span className="nav-group" style={{ margin: '0 4px' }}>
        {t('parc.nav.sections')}
      </span>
      <ul className="tiles pc-nav">
        {SECTIONS.map((s) => (
          <li key={s} className="span2">
            <NavLink to={`${base}/${s}`} className={({ isActive }) => `tile row${isActive && !tool && sec === s ? ' active' : ''}`} aria-current={!tool && sec === s ? 'page' : undefined}>
              <span className="tile-label">{t(`parc.section.${s}`)}</span>
              {counts && counts[s].n > 0 && <span className="tile-count">{counts[s].n}</span>}
              {counts && counts[s].toValidate > 0 && (
                <span className="pc-navtv" aria-label={t('parc.count.toValidate.aria', { n: String(counts[s].toValidate) })}>
                  {counts[s].toValidate}
                </span>
              )}
            </NavLink>
          </li>
        ))}
      </ul>
      <span className="nav-group" style={{ margin: '8px 4px 0' }}>
        {t('parc.nav.tools')}
      </span>
      <ul className="tiles pc-nav">
        {TOOLS.map((k) => (
          <li key={k} className="span2">
            <NavLink to={`${base}/${k}`} className={({ isActive }) => `tile row${isActive ? ' active' : ''}`}>
              <span className="tile-label">{t(`parc.tool.${k}`)}</span>
            </NavLink>
          </li>
        ))}
      </ul>
      <div className="inherit-card">
        <span className="nav-group">{t('parc.nav.inherit')}</span>
        <code>{v.stamp ?? `${draft.doc.level}:${draft.doc.code}`}</code>
      </div>
    </>
  );

  const Section = SECTION_VIEW[sec];
  return (
    <DraftProvider value={draft}>
      <StudioShell
        navLabel={t('parc.nav.label')}
        asideLabel={t('parc.panel.sources')}
        crumbs={
          <>
            <Link to="/admin/studio/parcours">{t('parc.list.title')}</Link>
            <span aria-hidden="true"> / </span>
            <span>{draft.doc.speculation}</span>
            <span aria-hidden="true"> / </span>
            <span className="crumb-strong">{draft.doc.code}</span>
          </>
        }
        chip={
          <span className="pc-chiprow">
            <StatusBadge status={v.status} suspended={v.suspended} /> <span className="mono">{v.version}</span>
          </span>
        }
        nav={nav}
        main={
          <>
            <Header parcoursTitle={title} />
            {tool === 'relecture' ? <Review /> : tool === 'versions' ? <Versions family={family.data?.versions ?? []} parcoursId={v.parcours_id} /> : tool === 'historique' ? <History /> : tool === 'simulation' ? <Simulation /> : <Section />}
          </>
        }
        aside={!tool && sec !== 'general' && sec !== 'normes' && sec !== 'sources' ? <div ref={setPanelEl} className="pc-panel-slot" /> : undefined}
      />
    </DraftProvider>
  );
}
