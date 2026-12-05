import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { aggApi, type AggregatorSummary, type CountryMethods } from '../../api/aggregators';
import { Card, EmptyState, ErrorState, Pill, SkeletonRows, useToast } from '../../components/ui';
import { t } from '../../lib/i18n';
import { dateTime } from '../../lib/format';
import { useAuth } from '../auth';
import { usePageMeta } from '../hooks';
import CreateAggregator from '../aggregators/CreateAggregator';
import { AGGREGATORS_KEY, methodCell, usePacks } from '../aggregators/packs';
import { AggregatorStatePill, HealthCell, ReasonDialog, aggregatorRights, coverageLabel, tOr } from '../aggregators/common';


/** Moyens couverts, et routes qui visent cet agregateur (ex. « CM:orange_money »). */
function MethodsCell({ a, packs }: { a: AggregatorSummary; packs: { countries: CountryMethods[]; loading: boolean } }) {
  return (
    <>
      {a.methods.length ? a.methods.map((m) => methodCell(packs, m)).join(', ') : '—'}
      {a.routed_for.length > 0 && !packs.loading && <span className="cell-sub">{a.routed_for.map((k) => coverageLabel(k, packs.countries)).join(' · ')}</span>}
    </>
  );
}

function VersionCell({ a }: { a: AggregatorSummary }) {
  return (
    <>
      {a.active_version ? t('agg.version.active', { n: String(a.active_version) }) : t('agg.version.none')}
      {a.pending_version ? <span className="cell-sub">{t('agg.version.pending', { n: String(a.pending_version) })}</span> : null}
      <span className="cell-sub">{a.mode ? tOr(`agg.mode.${a.mode}`, t('agg.mode.unknown')) : t('agg.mode.none')}</span>
    </>
  );
}

export default function Aggregators() {
  usePageMeta(t('agg.nav'), t('agg.subtitle'));
  const { me, isLoading } = useAuth();
  const rights = aggregatorRights(me);
  const packs = usePacks();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: AGGREGATORS_KEY, queryFn: aggApi.list, select: (x) => x.data ?? [], enabled: rights.read });
  const [target, setTarget] = useState<AggregatorSummary | null>(null);
  const [creating, setCreating] = useState(false);
  const toggle = useMutation({
    mutationFn: (reason: string) => (target!.state === 'suspendu' ? aggApi.resume(target!.code, reason) : aggApi.suspend(target!.code, reason)),
    onSuccess: () => {
      toast(t(target!.state === 'suspendu' ? 'agg.resume.done' : 'agg.stop.done'));
      qc.invalidateQueries({ queryKey: AGGREGATORS_KEY });
      setTarget(null);
    },
  });
  if (isLoading || !me) return <SkeletonRows rows={4} cols={4} />;
  if (!rights.read) return <EmptyState title={t('agg.denied.title')}>{t('agg.denied.body')}</EmptyState>;

  const rows = q.data ?? [];
  const broken = rows.filter((a) => a.unavailable);
  const resuming = target?.state === 'suspendu';
  const closeDialog = () => {
    toggle.reset();
    setTarget(null);
  };
  return (
    <>
      <div className="toolbar">
        <span className="muted" aria-live="polite">
          {q.data ? t(rows.length > 1 ? 'agg.count.many' : 'agg.count.one', { n: String(rows.length) }) : ''}
        </span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => q.refetch()} disabled={q.isFetching}>
          {t('agg.refresh')}
        </button>
        <Link to="/admin/routage" className="btn btn-ghost btn-sm">
          {t('route.go')}
        </Link>
        {rights.write && (
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setCreating(true)}>
            {t('agg.create.button')}
          </button>
        )}
      </div>
      {broken.length > 0 && (
        <div className="error-state compact" role="alert">
          <span className="error-icon" aria-hidden="true">
            !
          </span>
          <div>
            <h3>{t('agg.unavailable.title')}</h3>
            <p>{t('agg.unavailable.banner', { n: String(broken.length) })}</p>
          </div>
        </div>
      )}
      <Card id="aggregators-list" title={t('agg.title')} padded>
        {q.isLoading ? (
          <SkeletonRows rows={4} cols={6} />
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title={t('agg.list.empty.title')}>{t('agg.list.empty.body')}</EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="table table-stack">
              <caption className="sr-only">{t('agg.list.caption')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('agg.col.name')}</th>
                  <th scope="col">{t('agg.col.state')}</th>
                  <th scope="col">{t('agg.col.health')}</th>
                  <th scope="col">{t('agg.col.methods')}</th>
                  <th scope="col">{t('agg.col.version')}</th>
                  <th scope="col">
                    <span className="sr-only">{t('agg.col.actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => {
                  // ligne du fichier : lecture seule, ni fiche ni action (le serveur repond 404)
                  const fromFile = a.source === 'fichier';
                  return (
                    <tr key={a.code} data-source={a.source}>
                      <td>
                        {fromFile ? <span>{a.label}</span> : <Link to={`/admin/agregateurs/${encodeURIComponent(a.code)}`}>{a.label}</Link>}
                        <span className="cell-sub mono">{a.code}</span>
                        {fromFile && (
                          <span className="cell-sub">
                            <Pill tone="neutral">{t('agg.source.fichier')}</Pill> <span className="muted">{t('agg.file.readonly')}</span>
                          </span>
                        )}
                        {a.is_default && (
                          <span className="cell-sub">
                            <Pill tone="info">{t('agg.default')}</Pill>
                          </span>
                        )}
                        {a.masks_file_connector && <span className="cell-sub">{t('agg.masks')}</span>}
                      </td>
                      <td>
                        <AggregatorStatePill state={a.state} />
                        {a.unavailable && (
                          <span className="cell-sub">
                            <Pill tone="crit">{t('agg.unavailable.title')}</Pill> {tOr(`agg.unavailable.${a.unavailable.reason}`, t('agg.unavailable.unknown'))}
                            {a.unavailable.since ? ` · ${dateTime(a.unavailable.since)}` : ''}
                          </span>
                        )}
                      </td>
                      <td>
                        <HealthCell health={a.health} />
                      </td>
                      <td>
                        <MethodsCell a={a} packs={packs} />
                      </td>
                      <td>{fromFile ? '—' : <VersionCell a={a} />}</td>
                      <td className="right">
                        {!fromFile && (
                          <>
                            <Link className="btn btn-ghost btn-sm" to={`/admin/agregateurs/${encodeURIComponent(a.code)}`} aria-label={t('agg.open.label', { name: a.label })}>
                              {t('agg.open')}
                            </Link>{' '}
                            {rights.write && a.state !== 'archive' && a.state !== 'brouillon' && (
                              <button type="button" className={a.state === 'suspendu' ? 'btn btn-ghost btn-sm' : 'btn btn-danger btn-sm'} onClick={() => setTarget(a)} aria-label={`${t(a.state === 'suspendu' ? 'agg.resume' : 'agg.stop')} : ${a.label}`}>
                                {t(a.state === 'suspendu' ? 'agg.resume' : 'agg.stop')}
                              </button>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <CreateAggregator open={creating} takenCodes={rows.map((a) => a.code)} onClose={() => setCreating(false)} />
      <ReasonDialog
        open={!!target}
        title={target ? t(resuming ? 'agg.resume.title' : 'agg.stop.title', { name: target.label }) : ''}
        body={t(resuming ? 'agg.resume.body' : 'agg.stop.body')}
        confirmLabel={t(resuming ? 'agg.resume.confirm' : 'agg.stop.confirm')}
        label={t('agg.reason')}
        help={t('agg.reason.help')}
        tooShort={t('agg.reason.short')}
        danger={!resuming}
        pending={toggle.isPending}
        error={toggle.error}
        onConfirm={(r) => toggle.mutate(r)}
        onClose={closeDialog}
      />
    </>
  );
}
