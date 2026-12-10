import { useQuery } from '@tanstack/react-query';
import { parcoursConsole, type ExecutionStats, type OrgExecutionRow, type OrgExecutionView } from '../../api/parcoursConsole';
import { Card, EmptyState, ErrorState, Pill, SkeletonRows } from '../../components/ui';
import { num } from '../../lib/format';
import { t } from '../../lib/i18n';
import { bpText, hasEnoughContributors, humanize, isRate, K_MIN, round5, tOr } from './logic';
import './i18n';

/** Part sensible (tache indispensable non faite, retard grave) : publiee seulement a partir de 20 proprietaires. */
const SENSITIVE_MIN = 20;

function Masked() {
  return <Pill tone="neutral">{t('porg.masked')}</Pill>;
}

/** Une ligne n'est montree que si elle est non masquee, avec au moins K_MIN proprietaires et des stats ; tout le reste est masque. */
export function isExecutionPublished(r: OrgExecutionRow): r is OrgExecutionRow & { contributors: number; stats: ExecutionStats } {
  return r.masked === false && hasEnoughContributors(r.contributors) && r.stats !== null && typeof r.stats === 'object';
}

function Stats({ s }: { s: ExecutionStats }) {
  const shareOk = hasEnoughContributors(s.share_contributors);
  const sensitive = (bp: number | null, base: number | null | undefined) => isRate(bp) && typeof base === 'number' && base >= SENSITIVE_MIN;
  const status = Object.entries(s.by_status_bp ?? {}).filter(([, v]) => isRate(v ?? null));
  return (
    <>
      <td className="num">{isRate(s.on_time_bp) && hasEnoughContributors(s.on_time_contributors) ? bpText(s.on_time_bp) : <Masked />}</td>
      <td className="num">
        {typeof s.late_mean_tenths === 'number' && hasEnoughContributors(s.late_contributors) ? t('porg.exec.late', { d: num(s.late_mean_tenths / 10, 1) }) : <Masked />}
      </td>
      <td className="num">{shareOk && sensitive(s.critical_missed_bp, s.share_contributors) ? bpText(s.critical_missed_bp as number) : <Masked />}</td>
      <td className="num">{shareOk && sensitive(s.grave_bp, s.grave_contributors ?? s.share_contributors) ? bpText(s.grave_bp as number) : <Masked />}</td>
      <td className="num">{shareOk && isRate(s.adjusted_bp) ? bpText(s.adjusted_bp) : <Masked />}</td>
      <td>
        {shareOk && status.length > 0 ? (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {status.map(([k, v]) => (
              <li key={k}>
                {tOr(`porg.status.${k}`, humanize(k))} : {bpText(v as number)}
              </li>
            ))}
          </ul>
        ) : (
          <Masked />
        )}
      </td>
    </>
  );
}

export function ExecutionTable({ view, period }: { view: OrgExecutionView; period: string }) {
  return (
    <div className="table-wrap">
      <table className="table table-stack">
        <caption className="sr-only">{t('porg.exec.caption')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('porg.exec.col.scope')}</th>
            <th scope="col">{t('porg.col.farms')}</th>
            <th scope="col">{t('porg.exec.col.ontime')}</th>
            <th scope="col">{t('porg.exec.col.late')}</th>
            <th scope="col">{t('porg.exec.col.critical')}</th>
            <th scope="col">{t('porg.exec.col.grave')}</th>
            <th scope="col">{t('porg.exec.col.adjusted')}</th>
            <th scope="col">{t('porg.exec.col.status')}</th>
          </tr>
        </thead>
        <tbody>
          {view.rows.map((r, i) =>
            isExecutionPublished(r) ? (
              <tr key={i}>
                <td>
                  {r.parcours === null ? t('porg.exec.all') : (r.parcours_label ?? humanize(r.parcours))}
                  <span className="cell-sub mono">{period}</span>
                </td>
                <td className="num">{round5(r.contributors)}</td>
                <Stats s={r.stats} />
              </tr>
            ) : (
              // Masquee : aucune valeur, aucun nom (ni parcours, ni production).
              <tr key={i} data-masked="true">
                <td className="mono">{period}</td>
                <td colSpan={7}>
                  <Masked /> <span className="muted">{t('porg.masked.row', { k: String(K_MIN) })}</span>
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}

export default function ExecutionCard({ orgId, period, enabled }: { orgId: string; period: string; enabled: boolean }) {
  const q = useQuery({ queryKey: ['porg-execution', orgId, period], queryFn: () => parcoursConsole.orgExecution(orgId, period), enabled });
  return (
    <Card id="porg-execution" title={t('porg.exec.title')} padded>
      <p className="muted small" style={{ marginTop: 0 }}>{t('porg.exec.sub', { k: String(K_MIN) })}</p>
      {!enabled ? (
        <p className="muted">{t('porg.denied')}</p>
      ) : q.isLoading ? (
        <SkeletonRows rows={3} cols={6} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data || q.data.rows.length === 0 ? (
        <EmptyState title={t('porg.exec.empty.title')}>{t('porg.exec.empty.body')}</EmptyState>
      ) : (
        <ExecutionTable view={q.data} period={period} />
      )}
    </Card>
  );
}
