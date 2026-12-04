import { useEffect, useRef } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useLocation } from 'react-router';
import { routingApi, type CountryMethods, type Route, type RoutingJournalEntry } from '../../api/aggregators';
import { Card, EmptyState, ErrorState, SkeletonRows } from '../../components/ui';
import { dateTime } from '../../lib/format';
import { t } from '../../lib/i18n';
import { countryName, methodLabel, shortId, tOr } from './common';

/** Libelle d'une action du journal du routage ; une action inconnue (serveur plus recent) reste lisible. */
export function routingActionLabel(action: string): string {
  const words = action.replace(/[_-]+/g, ' ').trim();
  return tOr(`route.journal.action.${action}`, words ? words[0].toUpperCase() + words.slice(1) : '—');
}

/** Routes d'un `avant` ou `apres` du diff de `routage_remplace` ; null si la valeur n'est pas une liste de routes lisible. */
export function diffRoutes(v: unknown): Route[] | null {
  if (!Array.isArray(v)) return null;
  const ok = v.filter((r): r is Route => !!r && typeof r === 'object' && typeof (r as Route).method === 'string' && typeof (r as Route).aggregator === 'string');
  return ok.length === v.length ? ok : null;
}

function RouteLines({ routes, countries }: { routes: Route[]; countries: CountryMethods[] }) {
  if (routes.length === 0) return <p className="muted small">{t('route.journal.none')}</p>;
  return (
    <ul className="small">
      {routes.map((r, i) => (
        <li key={`${r.country}|${r.method}|${r.aggregator}|${i}`}>
          {t('route.journal.line', {
            country: r.country ? countryName(r.country) : t('route.country.all'),
            method: methodLabel(countries, r.method, r.country),
            aggregator: r.aggregator,
            priority: String(r.priority),
            weight: String(r.weight ?? 100),
            off: r.enabled === false ? t('route.journal.off') : '',
          })}
        </li>
      ))}
    </ul>
  );
}

function Entry({ e, countries }: { e: RoutingJournalEntry; countries: CountryMethods[] }) {
  const before = diffRoutes(e.diff?.avant);
  const after = diffRoutes(e.diff?.apres);
  return (
    <li>
      <span>
        <strong>{routingActionLabel(e.action)}</strong>
        <span className="cell-sub">
          {t('agg.journal.by', { actor: e.actor_id ? shortId(e.actor_id) : t('agg.journal.system') })}
          {e.reason ? ` · ${e.reason}` : ''}
        </span>
        {e.action === 'routage_remplace' && before && after && (
          <details>
            <summary>
              {t('route.journal.counts', { before: String(before.length), after: String(after.length) })} · {t('route.journal.detail')}
            </summary>
            <h4 className="small">{t('route.journal.before')}</h4>
            <RouteLines routes={before} countries={countries} />
            <h4 className="small">{t('route.journal.after')}</h4>
            <RouteLines routes={after} countries={countries} />
          </details>
        )}
      </span>
      <span className="mono muted">{dateTime(e.at)}</span>
    </li>
  );
}

/** Journal du routage (GET /admin/payment-routing/journal) : remplacements de table, arret global et reprise, du plus recent au plus ancien. */
export default function RoutingJournalCard({ countries }: { countries: CountryMethods[] }) {
  const q = useInfiniteQuery({
    queryKey: ['admin-payment-routing', 'journal'],
    queryFn: ({ pageParam }) => routingApi.journal(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const rows = q.data?.pages.flatMap((p) => p.data ?? []) ?? [];
  // le lien « Voir le journal du routage » (#routing-journal) amene ici une fois le journal charge
  const { hash } = useLocation();
  const box = useRef<HTMLDivElement>(null);
  const done = useRef(false);
  useEffect(() => {
    if (hash !== '#routing-journal' || q.isLoading || done.current) return;
    done.current = true;
    box.current?.scrollIntoView?.({ block: 'start' });
    box.current?.focus({ preventScroll: true });
  }, [hash, q.isLoading]);
  return (
    <div id="routing-journal" ref={box} tabIndex={-1} style={{ outline: 'none' }}>
    <Card id="routing-journal" title={t('route.journal.title')} padded>
      {q.isLoading ? (
        <SkeletonRows rows={3} cols={3} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} compact />
      ) : rows.length === 0 ? (
        <EmptyState title={t('route.journal.empty')} />
      ) : (
        <>
          <ol className="list-rows" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {rows.map((e, i) => (
              <Entry key={`${e.at}-${i}`} e={e} countries={countries} />
            ))}
          </ol>
          {q.hasNextPage && (
            <p>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>
                {t('route.journal.more')}
              </button>
            </p>
          )}
        </>
      )}
    </Card>
    </div>
  );
}
