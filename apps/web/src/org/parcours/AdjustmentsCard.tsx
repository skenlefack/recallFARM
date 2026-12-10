import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { parcoursConsole, type OrgAdjustmentsView } from '../../api/parcoursConsole';
import { Card, EmptyState, ErrorState, Pill, SkeletonRows } from '../../components/ui';
import { t } from '../../lib/i18n';
import { bpText, humanize, isAggregatePublished, K_MIN, showsAdjustedValues, valueText } from './logic';
import './i18n';

const shortId = (id: string) => id.slice(0, 8);

export function AdjustmentsTable({ view, canDetail }: { view: OrgAdjustmentsView; canDetail: boolean }) {
  const [detail, setDetail] = useState(false);
  // un reglage masque ne reapparait pas dans le detail par ferme
  const hiddenParams = new Set(view.aggregate.filter((a) => !isAggregatePublished(a) || !showsAdjustedValues(a.farms, a.share_adjusted_bp, a.contributors)).map((a) => a.param));
  return (
    <>
      <div className="table-wrap">
        <table className="table table-stack">
          <caption className="sr-only">{t('porg.adj.caption')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('porg.adj.col.param')}</th>
              <th scope="col">{t('porg.adj.col.farms')}</th>
              <th scope="col">{t('porg.adj.col.share')}</th>
              <th scope="col">{t('porg.adj.col.median')}</th>
            </tr>
          </thead>
          <tbody>
            {view.aggregate.map((a, i) =>
              isAggregatePublished(a) ? (
                <tr key={a.param}>
                  <td>
                    {a.param_label ?? humanize(a.param)}
                    <span className="cell-sub mono">{a.param}</span>
                  </td>
                  <td className="num">{a.farms}</td>
                  {showsAdjustedValues(a.farms, a.share_adjusted_bp, a.contributors) ? (
                    <>
                      <td className="num">{bpText(a.share_adjusted_bp as number)}</td>
                      <td className="num">{valueText(a.median)}</td>
                    </>
                  ) : (
                    // moins de K_MIN fermes ont ajuste : la mediane serait la valeur exacte d'une ferme (C2)
                    <td colSpan={2}>
                      <Pill tone="neutral">{t('porg.masked')}</Pill> <span className="muted">{t('porg.masked.long', { k: String(K_MIN) })}</span>
                    </td>
                  )}
                </tr>
              ) : (
                // Masque : ni le reglage, ni le nombre de fermes, ni la mediane ne sont rendus.
                <tr key={`masked-${i}`} data-masked="true">
                  <td>{t('porg.adj.masked.param')}</td>
                  <td colSpan={3}>
                    <Pill tone="neutral">{t('porg.masked')}</Pill> <span className="muted">{t('porg.masked.long', { k: String(K_MIN) })}</span>
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
      {canDetail && (
        <div style={{ marginTop: 12 }}>
          <button type="button" className="btn btn-ghost" aria-expanded={detail} aria-controls="porg-adj-detail" onClick={() => setDetail((d) => !d)}>
            {detail ? t('porg.adj.detail.hide') : t('porg.adj.detail')}
          </button>
          {detail && (
            <section id="porg-adj-detail" aria-label={t('porg.adj.detail.title', { n: String(view.by_farm.length) })} style={{ marginTop: 8 }}>
              <h4 className="h-sm">{t('porg.adj.detail.title', { n: String(view.by_farm.length) })}</h4>
              {view.by_farm.length === 0 ? (
                <p className="muted">{t('porg.adj.detail.none')}</p>
              ) : (
                <div className="table-wrap">
                  <table className="table table-stack">
                    <caption className="sr-only">{t('porg.adj.detail.caption')}</caption>
                    <thead>
                      <tr>
                        <th scope="col">{t('porg.adj.detail.farm')}</th>
                        <th scope="col">{t('porg.adj.detail.params')}</th>
                        <th scope="col">{t('porg.adj.detail.reminders')}</th>
                        <th scope="col">{t('porg.adj.detail.personal')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {view.by_farm.map((f) => (
                        <tr key={f.farm_id}>
                          <td className="mono">{t('porg.adj.detail.farmid', { id: shortId(f.farm_id) })}</td>
                          <td>{f.adjusted_params.filter((c) => !hiddenParams.has(c)).map(humanize).join(', ') || '—'}</td>
                          <td className="num">{f.reminders_off ?? 0}</td>
                          <td className="num">{f.personal_tasks ?? 0}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </>
  );
}

export default function AdjustmentsCard({ orgId, period, enabled }: { orgId: string; period: string; enabled: boolean }) {
  const q = useQuery({ queryKey: ['porg-adjustments', orgId, period], queryFn: () => parcoursConsole.orgAdjustments(orgId, period), enabled });
  return (
    <Card id="porg-adjustments" title={t('porg.adj.title')} padded>
      <p className="muted small" style={{ marginTop: 0 }}>{t('porg.adj.sub')}</p>
      {!enabled ? (
        <p className="muted">{t('porg.denied')}</p>
      ) : q.isLoading ? (
        <SkeletonRows rows={3} cols={4} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data || (q.data.aggregate.length === 0 && q.data.by_farm.length === 0) ? (
        <EmptyState title={t('porg.adj.empty.title')}>{t('porg.adj.empty.body')}</EmptyState>
      ) : (
        <AdjustmentsTable view={q.data} canDetail />
      )}
    </Card>
  );
}
