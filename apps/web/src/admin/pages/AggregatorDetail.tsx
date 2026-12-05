import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { ApiError } from '../../api/client';
import { aggApi } from '../../api/aggregators';
import { Card, EmptyState, ErrorState, Pill, SkeletonRows, useToast } from '../../components/ui';
import { dateTime, money } from '../../lib/format';
import { t } from '../../lib/i18n';
import { useAuth } from '../auth';
import { usePageMeta } from '../hooks';
import { AggregatorStatePill, HealthCell, ReasonDialog, Row, aggregatorRights, humanize, methodLabel, tOr, withTech } from '../aggregators/common';
import CallbackCard from '../aggregators/CallbackCard';
import JournalCard from '../aggregators/JournalCard';
import SecretsCard from '../aggregators/SecretsCard';
import TestsCard from '../aggregators/TestsCard';
import { useCountries } from '../aggregators/packs';
import VersionsCard from '../aggregators/VersionsCard';

export default function AggregatorDetail() {
  const { code = '' } = useParams();
  const { me, isLoading } = useAuth();
  const rights = aggregatorRights(me);
  const countries = useCountries();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['admin-aggregator', code], queryFn: () => aggApi.get(code), enabled: rights.read && !!code });
  const agg = q.data;
  usePageMeta(agg?.label ?? t('agg.nav'), t('agg.subtitle'));
  const [stopping, setStopping] = useState(false);
  const toggle = useMutation({
    mutationFn: (reason: string) => (agg!.state === 'suspendu' ? aggApi.resume(code, reason) : aggApi.suspend(code, reason)),
    onSuccess: () => {
      toast(t(agg!.state === 'suspendu' ? 'agg.resume.done' : 'agg.stop.done'));
      qc.invalidateQueries({ queryKey: ['admin-aggregator', code] });
      qc.invalidateQueries({ queryKey: ['admin-aggregators'] });
      setStopping(false);
    },
  });
  const versions = useQuery({ queryKey: ['admin-aggregator', code, 'versions'], queryFn: () => aggApi.versions(code), select: (x) => x.data ?? [], enabled: rights.read && !!code });
  if (isLoading || !me) return <SkeletonRows rows={4} cols={4} />;
  if (!rights.read) return <EmptyState title={t('agg.denied.title')}>{t('agg.denied.body')}</EmptyState>;
  const back = (
    <Link to="/admin/agregateurs" className="btn btn-ghost btn-sm">
      {t('agg.back')}
    </Link>
  );
  if (q.isLoading) return <SkeletonRows rows={5} cols={3} />;
  if (q.error instanceof ApiError && q.error.status === 404) return <EmptyState title={t('agg.notfound.title')} action={back}>{t('agg.notfound.body')}</EmptyState>;
  if (q.isError || !agg) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;

  const resuming = agg.state === 'suspendu';
  // le brouillon ouvert (et non encore soumis) recoit les nouveaux secrets
  const draft = versions.data?.find((v) => v.state === 'brouillon')?.version ?? null;
  const params = Object.entries(agg.params);
  return (
    <>
      <div className="toolbar">
        {back}
        {rights.write && agg.state !== 'archive' && agg.state !== 'brouillon' && (
          <button type="button" className={resuming ? 'btn btn-ghost btn-sm' : 'btn btn-danger btn-sm'} onClick={() => setStopping(true)}>
            {t(resuming ? 'agg.resume' : 'agg.stop')}
          </button>
        )}
      </div>
      {agg.unavailable && (
        <div className="error-state compact" role="alert">
          <span className="error-icon" aria-hidden="true">
            !
          </span>
          <div>
            <h3>{t('agg.unavailable.title')}</h3>
            <p>
              {t('agg.unavailable.body')} ({tOr(`agg.unavailable.${agg.unavailable.reason}`, t('agg.unavailable.unknown'))})
            </p>
          </div>
        </div>
      )}
      {agg.suspended && (
        <div className="error-state compact" role="status">
          <span className="error-icon" aria-hidden="true">
            !
          </span>
          <div>
            <h3>{t('agg.suspended.title')}</h3>
            <p>{t('agg.suspended.body', { date: agg.suspended.at ? dateTime(agg.suspended.at) : '—', reason: agg.suspended.reason ?? '—' })}</p>
          </div>
        </div>
      )}
      <Card id="agg-summary" title={agg.label} padded>
        <dl className="dl">
          <Row label={t('agg.col.state')}>
            <AggregatorStatePill state={agg.state} /> {agg.is_default && <Pill tone="info">{t('agg.default')}</Pill>}
          </Row>
          <Row label={t('agg.col.health')}>
            <HealthCell health={agg.health} />
          </Row>
          <Row label={t('agg.col.methods')}>{agg.methods.map((m) => methodLabel(countries, m)).join(', ') || '—'}</Row>
          <Row label={t('agg.col.version')}>
            {agg.active_version ? t('agg.version.active', { n: String(agg.active_version) }) : t('agg.version.none')} · {agg.mode ? tOr(`agg.mode.${agg.mode}`, t('agg.mode.unknown')) : t('agg.mode.none')}
          </Row>
          <Row label="Code">
            <span className="mono">{agg.code}</span> · {tOr(`agg.source.${agg.source}`, t('agg.source.unknown'))}
          </Row>
        </dl>
        {agg.balance && <p className="muted small">{t('agg.balance', { amount: money(agg.balance.amount_minor, agg.balance.currency), date: dateTime(agg.balance.at) })}</p>}
      </Card>
      <Card id="agg-params" title={t('agg.card.params')} padded>
        {params.length === 0 ? (
          <p className="muted">{t('agg.params.empty')}</p>
        ) : (
          <dl className="dl">
            {params.map(([k, v]) => (
              <Row key={k} label={withTech(tOr(`agg.param.${k}`, humanize(k)), k)}>
                <span className="mono">{v}</span>
              </Row>
            ))}
          </dl>
        )}
      </Card>
      <SecretsCard agg={agg} draft={draft} canWrite={rights.write} />
      <CallbackCard agg={agg} />
      <VersionsCard agg={agg} canWrite={rights.write} />
      <TestsCard agg={agg} canTest={rights.test} canPay={rights.write} />
      <JournalCard code={code} />
      <ReasonDialog
        open={stopping}
        title={t(resuming ? 'agg.resume.title' : 'agg.stop.title', { name: agg.label })}
        body={t(resuming ? 'agg.resume.body' : 'agg.stop.body')}
        confirmLabel={t(resuming ? 'agg.resume.confirm' : 'agg.stop.confirm')}
        label={t('agg.reason')}
        help={t('agg.reason.help')}
        tooShort={t('agg.reason.short')}
        danger={!resuming}
        pending={toggle.isPending}
        error={toggle.error}
        onConfirm={(r) => toggle.mutate(r)}
        onClose={() => (toggle.reset(), setStopping(false))}
      />
    </>
  );
}
