import { useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { notificationsApi, type AdminNotification } from '../../api/aggregators';
import { Card, EmptyState, ErrorState, Pill, SkeletonRows, useToast } from '../../components/ui';
import { dateTime } from '../../lib/format';
import { t } from '../../lib/i18n';
import { useAuth } from '../auth';
import { usePageMeta } from '../hooks';
import { aggregatorRights, tOr } from '../aggregators/common';

export const NOTIFICATIONS_KEY = ['admin-notifications'] as const;
/** Interrogation du badge : toutes les 60 s, onglet visible seulement (aucune requete en arriere-plan). */
export const BADGE_POLL_MS = 60_000;

/** Delai d'interrogation du badge : 60 s onglet visible, aucune interrogation onglet cache. */
export const badgeInterval = (): number | false => (typeof document !== 'undefined' && document.visibilityState === 'visible' ? BADGE_POLL_MS : false);

/** Textes du nombre de non lues, au singulier ou au pluriel. */
export const unreadLabel = (n: number): string => (n === 0 ? t('notif.badge.none') : n === 1 ? t('notif.badge.one') : t('notif.badge.label', { n: String(n) }));
export const unreadLive = (n: number): string => (n === 0 ? t('notif.live.none') : n === 1 ? t('notif.live.one') : t('notif.live', { n: String(n) }));

/** Nombre de non lues pour le badge de l'en-tete (GET /admin/notifications?limit=1). */
export function useUnreadCount(enabled: boolean) {
  return useQuery({
    queryKey: [...NOTIFICATIONS_KEY, 'badge'],
    queryFn: () => notificationsApi.list({ limit: 1 }),
    select: (x) => x.unread_count,
    enabled,
    refetchInterval: badgeInterval,
    refetchIntervalInBackground: false,
  });
}

/** Phrase d'une notification, traduite par action ; une action inconnue (serveur plus recent) reste lisible. */
export function notificationText(n: AdminNotification): string {
  const vars = { actor: n.actor_name ?? t('notif.actor.unknown'), aggregator: n.aggregator ?? '—', version: n.version != null ? String(n.version) : '—' };
  return tOr(`notif.action.${n.action}`, t('notif.action.unknown', { action: n.action }), vars);
}

function NotificationRow({ n, onRead, pending }: { n: AdminNotification; onRead: (id: string) => void; pending: boolean }) {
  const text = notificationText(n);
  return (
    <li data-unread={!n.read_at}>
      <span>
        <strong>{text}</strong> {!n.read_at && <Pill tone="info">{t('notif.new')}</Pill>}
        {n.reason && <span className="cell-sub">{t('notif.reason', { reason: n.reason })}</span>}
        <span className="cell-sub">
          {n.entity === 'payment_routing' ? (
            <Link to="/admin/routage#routing-journal">{t('notif.link.routing')}</Link>
          ) : n.aggregator ? (
            <Link to={`/admin/agregateurs/${encodeURIComponent(n.aggregator)}`}>{t('notif.link.aggregator', { aggregator: n.aggregator })}</Link>
          ) : null}
        </span>
      </span>
      <span style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <span className="mono muted">{dateTime(n.created_at)}</span>
        {!n.read_at && (
          <button type="button" className="btn btn-ghost btn-sm" disabled={pending} aria-label={t('notif.markread.label', { text })} onClick={() => onRead(n.id)}>
            {t('notif.markread')}
          </button>
        )}
      </span>
    </li>
  );
}

export default function Notifications() {
  usePageMeta(t('notif.title'), t('notif.subtitle'));
  const { me, isLoading } = useAuth();
  const rights = aggregatorRights(me);
  const qc = useQueryClient();
  const toast = useToast();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const q = useInfiniteQuery({
    queryKey: [...NOTIFICATIONS_KEY, 'list', unreadOnly],
    queryFn: ({ pageParam }) => notificationsApi.list({ unread_only: unreadOnly, cursor: pageParam, limit: 20 }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: rights.read,
  });
  const read = useMutation({
    mutationFn: (body: { ids: string[] } | { all: true }) => notificationsApi.read(body),
    onSuccess: (_r, body) => {
      if ('all' in body) toast(t('notif.markall.done'));
      qc.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
    },
  });
  if (isLoading || !me) return <SkeletonRows rows={4} cols={3} />;
  if (!rights.read) return <EmptyState title={t('notif.denied.title')}>{t('notif.denied.body')}</EmptyState>;
  const rows = q.data?.pages.flatMap((p) => p.data) ?? [];
  const unread = q.data?.pages[0]?.unread_count ?? 0;
  return (
    <>
      <div className="toolbar">
        {/* pas de role=status ici : l'annonce polie est celle de l'en-tete (une seule, pas deux) */}
        <span className="muted">{q.data ? unreadLive(unread) : ''}</span>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} /> {t('notif.unread_only')}
        </label>
        <button type="button" className="btn btn-ghost btn-sm" disabled={unread === 0 || read.isPending} onClick={() => read.mutate({ all: true })}>
          {t('notif.markall')}
        </button>
      </div>
      <Card id="notifications-list" title={t('notif.title')} padded>
        {q.isLoading ? (
          <SkeletonRows rows={4} cols={3} />
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title={t(unreadOnly ? 'notif.empty.unread' : 'notif.empty.title')}>{unreadOnly ? '' : t('notif.empty.body')}</EmptyState>
        ) : (
          <>
            <ol className="list-rows" aria-label={t('notif.list.caption')} style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {rows.map((n) => (
                <NotificationRow key={n.id} n={n} pending={read.isPending} onRead={(id) => read.mutate({ ids: [id] })} />
              ))}
            </ol>
            {q.hasNextPage && (
              <p>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>
                  {t('notif.more')}
                </button>
              </p>
            )}
          </>
        )}
      </Card>
    </>
  );
}
