import { useQuery } from '@tanstack/react-query';
import { parcoursConsole, type OrgImpactCell, type OrgImpactView } from '../../api/parcoursConsole';
import { Card, EmptyState, ErrorState, Pill, SkeletonRows } from '../../components/ui';
import { t } from '../../lib/i18n';
import { bpText, hasEnoughContributors, humanize, isPublished, isRate, OBSERVANCE, round5, K_MIN, periodLabel, tOr, valueText } from './logic';
import './i18n';

const EVO_TONE = { amelioration: 'ok', stable: 'neutral', degradation: 'crit', inconnu: 'neutral' } as const;
const EVO_MARK = { amelioration: '▲', stable: '=', degradation: '▼', inconnu: '?' } as const;

function cellLabel(c: OrgImpactCell & { contributors: number }): string {
  const parcours = c.parcours_label ?? c.parcours ?? humanize(c.speculation);
  return c.observance_class ? t('porg.chart.label', { parcours, obs: tOr(`porg.obs.${c.observance_class}`, c.observance_class) }) : t('porg.chart.label.plain', { parcours });
}

/** Barres SVG faites main : une par cellule publiee, valeur ecrite et aria-label ; aucune barre ni nom pour une cellule masquee. */
function OnTimeChart({ cells, hidden }: { cells: (OrgImpactCell & { contributors: number })[]; hidden: number }) {
  const bars = cells.filter((c) => isRate(c.on_time_bp) && hasEnoughContributors(c.on_time_contributors));
  if (bars.length === 0 && hidden === 0) return null;
  const W = 520;
  const rowH = 30;
  const labelW = 190;
  const H = bars.length * rowH + 8;
  return (
    <figure style={{ margin: '16px 0 0' }}>
      <figcaption className="small muted" id="porg-chart-title">{t('porg.chart.title')}</figcaption>
      {bars.length > 0 && (
        <svg aria-hidden="true" focusable="false" width="100%" viewBox={`0 0 ${W} ${H}`} style={{ maxWidth: W, display: 'block' }}>
          {bars.map((c, i) => {
            const v = (c.on_time_bp as number) / 10_000;
            const label = cellLabel(c);
            const y = 4 + i * rowH;
            const w = Math.max(2, Math.round((W - labelW - 70) * v));
            return (
              <g key={`${c.parcours}-${c.observance_class ?? i}-${i}`}>
                <text x={0} y={y + 16} fontSize="12" fill="currentColor">{label.length > 30 ? `${label.slice(0, 29)}…` : label}</text>
                <rect x={labelW} y={y + 4} width={w} height={16} rx={3} fill="var(--blue-600, #0567B5)" />
                <text x={labelW + w + 6} y={y + 17} fontSize="12" fill="currentColor">{bpText(c.on_time_bp as number)}</text>
              </g>
            );
          })}
        </svg>
      )}
      <ul className="sr-only" aria-labelledby="porg-chart-title">
        {bars.map((c, i) => (
          <li key={i}>{t('porg.chart.bar', { label: cellLabel(c), pct: bpText(c.on_time_bp as number), n: String(round5(c.contributors)) })}</li>
        ))}
      </ul>
      {hidden > 0 && <p className="small muted" style={{ margin: '6px 0 0' }}>{hidden === 1 ? t('porg.chart.hidden.one', { k: String(K_MIN) }) : t('porg.chart.hidden.many', { n: String(hidden), k: String(K_MIN) })}</p>}
    </figure>
  );
}

export function ImpactTable({ view, period }: { view: OrgImpactView; period: string }) {
  const published = view.cells.filter(isPublished);
  const hidden = view.cells.length - published.length;
  return (
    <>
      <div className="table-wrap">
        <table className="table table-stack">
          <caption className="sr-only">{t('porg.impact.caption')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('porg.col.period')}</th>
              <th scope="col">{t('porg.col.parcours')}</th>
              <th scope="col">{t('porg.col.observance')}</th>
              <th scope="col">{t('porg.col.farms')}</th>
              <th scope="col">{t('porg.col.indicators')}</th>
              <th scope="col">{t('porg.col.ontime')}</th>
            </tr>
          </thead>
          <tbody>
            {view.cells.map((c, i) =>
              isPublished(c) ? (
                <tr key={i}>
                  <td className="mono">{c.period}</td>
                  <td>
                    {c.parcours_label ?? c.parcours ?? humanize(c.speculation)}
                  </td>
                  <td>{c.observance_class ? tOr(`porg.obs.${c.observance_class}`, c.observance_class) : '—'}</td>
                  <td className="num">{round5(c.contributors)}</td>
                  <td>
                    <ul className="plain-list" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                      {c.indicators.map((ind) =>
                        !hasEnoughContributors(ind.contributors) ? (
                          // moins de 5 fermes ont fourni cette valeur : ni libelle, ni valeur (F6)
                          <li key={ind.kpi} data-masked="true">
                            <Pill tone="neutral">{t('porg.masked')}</Pill> <span className="muted">{t('porg.masked.long', { k: String(K_MIN) })}</span>
                          </li>
                        ) : (
                        <li key={ind.kpi}>
                          {ind.label ?? humanize(ind.kpi)} : {valueText(ind.before)} → <b>{valueText(ind.now)}</b>{' '}
                          <Pill tone={EVO_TONE[ind.evolution] ?? 'neutral'}>
                            <span aria-hidden="true">{EVO_MARK[ind.evolution] ?? '?'} </span>
                            {tOr(`porg.evo.${ind.evolution}`, t('porg.evo.inconnu'))}
                          </Pill>
                          {ind.provisional && <span className="cell-sub">{t('porg.provisional')}</span>}
                        </li>
                        ),
                      )}
                    </ul>
                  </td>
                  <td className="num">{isRate(c.on_time_bp) && hasEnoughContributors(c.on_time_contributors) ? bpText(c.on_time_bp) : '—'}</td>
                </tr>
              ) : (
                // Masquee : le texte fixe ci-dessous est tout ce qui est rendu (ni parcours, ni classe, ni fermes, ni valeurs).
                <tr key={i} data-masked="true">
                  <td className="mono">{period}</td>
                  <td>{t('porg.masked')}</td>
                  <td>{(OBSERVANCE as readonly string[]).includes(c.observance_class) ? tOr(`porg.obs.${c.observance_class}`, '') : '—'}</td>
                  <td colSpan={3}>
                    <Pill tone="neutral">{t('porg.masked')}</Pill> <span className="muted">{t('porg.masked.row', { k: String(K_MIN) })}</span>
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
      <OnTimeChart cells={published} hidden={hidden} />
    </>
  );
}

export default function ImpactCard({ orgId, period, enabled }: { orgId: string; period: string; enabled: boolean }) {
  const q = useQuery({ queryKey: ['porg-impact', orgId, period], queryFn: () => parcoursConsole.orgImpact(orgId, period), enabled });
  return (
    <Card id="porg-impact" title={`${t('porg.impact.title')} · ${periodLabel(period)}`} padded>
      <p className="muted small" style={{ marginTop: 0 }}>{t('porg.impact.sub', { k: String(K_MIN) })}</p>
      {!enabled ? (
        <p className="muted">{t('porg.denied')}</p>
      ) : q.isLoading ? (
        <SkeletonRows rows={3} cols={5} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data || q.data.cells.length === 0 ? (
        <EmptyState title={t('porg.impact.empty.title')}>{t('porg.impact.empty.body')}</EmptyState>
      ) : (
        <ImpactTable view={q.data} period={period} />
      )}
    </Card>
  );
}
