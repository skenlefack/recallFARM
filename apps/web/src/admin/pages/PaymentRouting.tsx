import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ApiError } from '../../api/client';
import { aggApi, routingApi, type Route, type RoutingSettings, type RoutingView } from '../../api/aggregators';
import { Card, EmptyState, ErrorState, Pill, SkeletonRows, useToast } from '../../components/ui';
import { dateTime } from '../../lib/format';
import { t } from '../../lib/i18n';
import { useAuth } from '../auth';
import { usePageMeta } from '../hooks';
import { ReasonDialog, Row, aggregatorRights } from '../aggregators/common';
import { AGGREGATORS_KEY } from './Aggregators';

export const ROUTING_KEY = ['admin-payment-routing'] as const;

/** Ligne en cours d'edition : `key` est local (jamais envoye). */
export interface DraftRoute {
  key: number;
  country: string;
  method: string;
  aggregator: string;
  priority: number;
  weight: number;
  enabled: boolean;
}

let nextKey = 1;
export const toDraft = (r: Route): DraftRoute => ({
  key: nextKey++,
  country: r.country ?? '',
  method: r.method,
  aggregator: r.aggregator,
  priority: r.priority,
  weight: r.weight ?? 100,
  enabled: r.enabled ?? true,
});
export const fromDraft = (d: DraftRoute): Route => ({
  country: d.country.trim() === '' ? null : d.country.trim(),
  method: d.method.trim(),
  aggregator: d.aggregator,
  priority: d.priority,
  weight: d.weight,
  enabled: d.enabled,
});

/** Cle « pays:moyen » d'une route (« * » = tout pays), comme `routed_for` et `accept_uncovered`. */
export const coverageKey = (r: { country?: string | null; method: string }) => `${r.country ? r.country : '*'}:${r.method}`;

/** Couvertures actives de la table enregistree qui disparaitraient avec le brouillon (regle PAY-ROUTE-COVERAGE du serveur). */
export function lostCoverage(saved: Route[], draft: Route[]): string[] {
  const live = (rs: Route[]) => new Set(rs.filter((r) => r.enabled !== false).map(coverageKey));
  const after = live(draft);
  return [...live(saved)].filter((k) => !after.has(k)).sort();
}

/** Erreurs de saisie d'une ligne (cles i18n), dans les memes bornes que le fragment. */
export function routeProblems(d: DraftRoute): string[] {
  const out: string[] = [];
  if (d.country.trim() !== '' && !/^[A-Z]{2}$/.test(d.country.trim())) out.push('route.error.country');
  if (!/^[a-z0-9_]{2,30}$/.test(d.method.trim())) out.push('route.error.method');
  if (!d.aggregator) out.push('route.error.aggregator');
  if (!Number.isInteger(d.priority) || d.priority < 1 || d.priority > 9) out.push('route.error.priority');
  if (!Number.isInteger(d.weight) || d.weight < 0 || d.weight > 100) out.push('route.error.weight');
  return out;
}

const sameRoutes = (a: Route[], b: Route[]) => JSON.stringify(a) === JSON.stringify(b);
const SETTING_KEYS: (keyof RoutingSettings)[] = ['breaker_window_s', 'breaker_min_calls', 'breaker_failure_ratio_pct', 'breaker_open_s', 'initiate_budget_s'];

function HaltCard({ view, canWrite, onAsk }: { view: RoutingView; canWrite: boolean; onAsk: () => void }) {
  const halted = view.halted;
  return (
    <Card id="routing-halt" title={t('route.halt.title')} padded>
      {halted ? (
        <div className="error-state compact" role="status">
          <span className="error-icon" aria-hidden="true">
            !
          </span>
          <div>
            <h3>{t('route.halt.active')}</h3>
            <p>{t('route.halt.active.detail', { date: halted.at ? dateTime(halted.at) : '—', reason: halted.reason ?? '—' })}</p>
          </div>
        </div>
      ) : (
        <p>
          <Pill tone="ok">{t('route.halt.inactive')}</Pill>
        </p>
      )}
      <p className="muted small">{t('route.halt.help')}</p>
      {canWrite && (
        <div>
          <button type="button" className={halted ? 'btn btn-primary btn-sm' : 'btn btn-danger btn-sm'} onClick={onAsk}>
            {t(halted ? 'route.resume.button' : 'route.halt.button')}
          </button>
        </div>
      )}
    </Card>
  );
}

export default function PaymentRouting() {
  usePageMeta(t('route.title'), t('route.subtitle'));
  const { me, isLoading } = useAuth();
  const rights = aggregatorRights(me);
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ROUTING_KEY, queryFn: routingApi.get, enabled: rights.read });
  const aggs = useQuery({ queryKey: AGGREGATORS_KEY, queryFn: aggApi.list, select: (x) => x.data ?? [], enabled: rights.read });
  const [rows, setRows] = useState<DraftRoute[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [accept, setAccept] = useState(false);
  const [serverLost, setServerLost] = useState<string[]>([]);
  const [halting, setHalting] = useState(false);
  const view = q.data;

  // la table du serveur devient le brouillon des qu'elle change (react-query garde la meme reference si rien n'a change)
  useEffect(() => {
    if (view) {
      setRows(view.routes.map(toDraft));
      setErrors([]);
      setServerLost([]);
    }
  }, [view]);

  const draftRoutes = useMemo(() => rows.map(fromDraft), [rows]);
  const dirty = !!view && !sameRoutes(draftRoutes, view.routes.map((r) => fromDraft(toDraft(r))));
  const lost = useMemo(() => [...new Set([...(view ? lostCoverage(view.routes, draftRoutes) : []), ...serverLost])].sort(), [view, draftRoutes, serverLost]);
  const methodChoices = useMemo(() => [...new Set([...(aggs.data ?? []).flatMap((a) => a.methods), ...(view?.routes ?? []).map((r) => r.method)])].sort(), [aggs.data, view]);

  const save = useMutation({
    mutationFn: (reason: string) =>
      routingApi.put({ expected_generation: view!.generation, routes: draftRoutes, reason, ...(accept && lost.length ? { accept_uncovered: lost } : {}) }),
    onSuccess: (v) => {
      toast(t('route.save.done'));
      qc.setQueryData(ROUTING_KEY, v);
      qc.invalidateQueries({ queryKey: AGGREGATORS_KEY });
      setSaving(false);
      setAccept(false);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.rule === 'PAY-ROUTE-STALE') {
        // la table a change : on la recharge, le brouillon repart de la nouvelle generation
        setSaving(false);
        qc.invalidateQueries({ queryKey: ROUTING_KEY });
        toast(t('agg.rule.PAY-ROUTE-STALE'), 'err');
      } else if (e instanceof ApiError && e.rule === 'PAY-ROUTE-COVERAGE') {
        const u = e.details?.uncovered;
        if (Array.isArray(u)) setServerLost(u.filter((x): x is string => typeof x === 'string'));
      }
    },
  });
  const halt = useMutation({
    mutationFn: (reason: string) => (view?.halted ? routingApi.resume(reason) : routingApi.halt(reason)),
    onSuccess: (v) => {
      toast(t(view?.halted ? 'route.resume.done' : 'route.halt.done'));
      qc.setQueryData(ROUTING_KEY, v);
      setHalting(false);
    },
  });

  if (isLoading || !me) return <SkeletonRows rows={4} cols={4} />;
  if (!rights.read) return <EmptyState title={t('route.denied.title')}>{t('route.denied.body')}</EmptyState>;

  const edit = (key: number, patch: Partial<DraftRoute>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const ask = () => {
    const found = rows.flatMap((r, i) => routeProblems(r).map((k) => t('route.error.line', { n: String(i + 1), msg: t(k) })));
    setErrors(found);
    if (found.length === 0) setSaving(true);
  };
  const add = () => setRows((rs) => [...rs, { key: nextKey++, country: '', method: '', aggregator: '', priority: 5, weight: 100, enabled: true }]);
  const w = rights.write;

  return (
    <>
      <div className="toolbar">
        <Link to="/admin/agregateurs" className="btn btn-ghost btn-sm">
          {t('route.back')}
        </Link>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => q.refetch()} disabled={q.isFetching}>
          {t('agg.refresh')}
        </button>
      </div>
      {q.isLoading || aggs.isLoading ? (
        <SkeletonRows rows={5} cols={6} />
      ) : q.isError || !view ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <>
          <HaltCard view={view} canWrite={w} onAsk={() => setHalting(true)} />
          {(view.warnings?.length ?? 0) > 0 && (
            <div className="error-state compact" role="status" id="routing-warnings">
              <span className="error-icon" aria-hidden="true">
                !
              </span>
              <div>
                <h3>{t('route.warnings.title')}</h3>
                <p>{t('route.warnings.body')}</p>
                <ul className="small">
                  {view.warnings!.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}
          <Card id="routing-table" title={t('route.table.title')} padded>
            <p className="muted small">{t(`route.source.${view.source}`)}</p>
            <p className="muted small">{t('route.table.help')}</p>
            <div className="note" role="note">
              <strong>{t('route.nofallback.title')}</strong> {t('route.nofallback.body')}
            </div>
            {!w && <p className="muted small">{t('route.readonly')}</p>}
            {rows.length === 0 ? (
              <EmptyState title={t('route.empty.title')}>{t('route.empty.body')}</EmptyState>
            ) : (
              <div className="table-wrap">
                <table className="table table-stack">
                  <caption className="sr-only">{t('route.table.caption')}</caption>
                  <thead>
                    <tr>
                      <th scope="col">{t('route.col.country')}</th>
                      <th scope="col">{t('route.col.method')}</th>
                      <th scope="col">{t('route.col.aggregator')}</th>
                      <th scope="col">{t('route.col.priority')}</th>
                      <th scope="col">{t('route.col.weight')}</th>
                      <th scope="col">{t('route.col.enabled')}</th>
                      <th scope="col">
                        <span className="sr-only">{t('route.col.actions')}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => {
                      const n = String(i + 1);
                      return (
                        <tr key={r.key}>
                          <td>
                            <input className="input input-sm" style={{ width: 72 }} maxLength={2} value={r.country} placeholder={t('route.country.all')} disabled={!w} aria-label={t('route.country.label', { n })} onChange={(e) => edit(r.key, { country: e.target.value.toUpperCase() })} />
                          </td>
                          <td>
                            <input className="input input-sm" list="route-methods" maxLength={30} value={r.method} disabled={!w} aria-label={t('route.method.label', { n })} onChange={(e) => edit(r.key, { method: e.target.value })} />
                          </td>
                          <td>
                            <select className="input input-sm" value={r.aggregator} disabled={!w} aria-label={t('route.aggregator.label', { n })} onChange={(e) => edit(r.key, { aggregator: e.target.value })}>
                              <option value="">{t('route.aggregator.pick')}</option>
                              {(aggs.data ?? []).map((a) => (
                                <option key={a.code} value={a.code}>
                                  {a.label}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <select className="input input-sm" style={{ width: 64 }} value={String(r.priority)} disabled={!w} aria-label={t('route.priority.label', { n })} onChange={(e) => edit(r.key, { priority: Number(e.target.value) })}>
                              {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((p) => (
                                <option key={p} value={p}>
                                  {p}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <input className="input input-sm" style={{ width: 80 }} type="number" min={0} max={100} step={1} value={Number.isNaN(r.weight) ? '' : r.weight} disabled={!w} aria-label={t('route.weight.label', { n })} onChange={(e) => edit(r.key, { weight: e.target.value === '' ? NaN : Number(e.target.value) })} />
                          </td>
                          <td>
                            <input type="checkbox" checked={r.enabled} disabled={!w} aria-label={t('route.enabled.label', { n })} onChange={(e) => edit(r.key, { enabled: e.target.checked })} />
                          </td>
                          <td className="right">
                            {w && (
                              <button type="button" className="btn btn-ghost btn-sm" aria-label={t('route.remove.label', { n })} onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>
                                {t('route.remove')}
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <datalist id="route-methods">
                  {methodChoices.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </div>
            )}
            {lost.length > 0 && (
              <div className="error-state compact" role="status" id="routing-lost">
                <span className="error-icon" aria-hidden="true">
                  !
                </span>
                <div>
                  <h3>{t('route.lost.title')}</h3>
                  <p>{t('route.lost.body')}</p>
                  <ul className="small">
                    {lost.map((k) => (
                      <li key={k} className="mono">
                        {k}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
            {errors.length > 0 && (
              <div className="form-error" role="alert">
                <p>{t('route.error.title')}</p>
                <ul>
                  {errors.map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              </div>
            )}
            <p className="muted small">{t('route.audit')}</p>
            {w && (
              <div className="toolbar">
                <button type="button" className="btn btn-ghost btn-sm" onClick={add}>
                  {t('route.add')}
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => (setRows(view.routes.map(toDraft)), setErrors([]), setServerLost([]))} disabled={!dirty}>
                  {t('route.reset')}
                </button>
                <button type="button" className="btn btn-primary btn-sm" onClick={ask} disabled={!dirty}>
                  {t('route.save')}
                </button>
              </div>
            )}
          </Card>
          <Card id="routing-settings" title={t('route.settings.title')} padded>
            <p className="muted small">{t('route.settings.help')}</p>
            <dl className="dl">
              {SETTING_KEYS.map((k) => (
                <Row key={k} label={t(`route.settings.${k}`)}>
                  {view.settings[k] ?? '—'}
                </Row>
              ))}
            </dl>
          </Card>
        </>
      )}
      <ReasonDialog
        open={saving}
        title={t('route.save.title')}
        body={t('route.save.body')}
        confirmLabel={t('route.save.confirm')}
        label={t('agg.reason')}
        help={t('agg.reason.help')}
        tooShort={t('agg.reason.short')}
        pending={save.isPending}
        error={save.error}
        confirmDisabled={lost.length > 0 && !accept}
        onConfirm={(r) => save.mutate(r)}
        onClose={() => (save.reset(), setSaving(false))}
      >
        {lost.length > 0 && (
          <div className="field">
            <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} /> {t('route.lost.confirm')}
            </label>
            <ul>
              {lost.map((k) => (
                <li key={k} className="mono">
                  {k}
                </li>
              ))}
            </ul>
          </div>
        )}
      </ReasonDialog>
      <ReasonDialog
        open={halting}
        title={t(view?.halted ? 'route.resume.dialog.title' : 'route.halt.dialog.title')}
        body={t(view?.halted ? 'route.resume.dialog.body' : 'route.halt.dialog.body')}
        confirmLabel={t(view?.halted ? 'route.resume.confirm' : 'route.halt.confirm')}
        label={t('agg.reason')}
        help={t('agg.reason.help')}
        tooShort={t('agg.reason.short')}
        danger={!view?.halted}
        pending={halt.isPending}
        error={halt.error}
        onConfirm={(r) => halt.mutate(r)}
        onClose={() => (halt.reset(), setHalting(false))}
      />
    </>
  );
}
