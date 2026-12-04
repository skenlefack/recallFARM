import { useInfiniteQuery } from '@tanstack/react-query';
import { aggApi } from '../../api/aggregators';
import { Card, EmptyState, ErrorState, SkeletonRows } from '../../components/ui';
import { dateTime } from '../../lib/format';
import { t } from '../../lib/i18n';
import { shortId } from './common';

/** Libelle d'une action ; une action inconnue (API plus recente) reste lisible : « disjoncteur_ouvert » -> « Disjoncteur ouvert ». */
export function actionLabel(action: string): string {
  const key = `agg.action.${action}`;
  const txt = t(key);
  if (txt !== key) return txt;
  const words = action.replace(/[_-]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : '—';
}

/** Journal de l'agregateur (audit_log), pagine par curseur. Le serveur n'y met jamais de valeur secrete. */
export default function JournalCard({ code }: { code: string }) {
  const q = useInfiniteQuery({
    queryKey: ['admin-aggregator', code, 'journal'],
    queryFn: ({ pageParam }) => aggApi.journal(code, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const rows = q.data?.pages.flatMap((p) => p.data ?? []) ?? [];
  return (
    <Card id="agg-journal" title={t('agg.card.journal')} padded>
      {q.isLoading ? (
        <SkeletonRows rows={3} cols={3} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} compact />
      ) : rows.length === 0 ? (
        <EmptyState title={t('agg.journal.empty')} />
      ) : (
        <>
          <ol className="list-rows" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {rows.map((e, i) => (
              <li key={`${e.at}-${i}`}>
                <span>
                  <strong>{actionLabel(e.action)}</strong>
                  {e.version != null && ` · ${t('agg.journal.version', { n: String(e.version) })}`}
                  <span className="cell-sub">
                    {t('agg.journal.by', { actor: e.actor_id ? shortId(e.actor_id) : t('agg.journal.system') })}
                    {e.reason ? ` · ${e.reason}` : ''}
                  </span>
                </span>
                <span className="mono muted">{dateTime(e.at)}</span>
              </li>
            ))}
          </ol>
          {q.hasNextPage && (
            <p>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>
                {t('agg.journal.more')}
              </button>
            </p>
          )}
        </>
      )}
    </Card>
  );
}
