import { useState } from 'react';
import { EmptyState, SkeletonRows } from '../../components/ui';
import { useAuth } from '../../admin/auth';
import { usePageMeta } from '../../admin/hooks';
import { t } from '../../lib/i18n';
import AdjustmentsCard from './AdjustmentsCard';
import ExecutionCard from './ExecutionCard';
import ImpactCard from './ImpactCard';
import LocksCard from './LocksCard';
import MessagingCard from './MessagingCard';
import { orgRights, periodLabel, periods } from './logic';
import './i18n';

/** Vue Structure des parcours (C10) : verrous, apport agrege (k >= 5), ajustements des membres. */
export default function OrgParcours() {
  usePageMeta(t('porg.title'), t('porg.subtitle'));
  const { me, membership, orgId, isLoading } = useAuth();
  const options = periods();
  const [period, setPeriod] = useState(options[0]);
  const rights = orgRights(me, membership);

  if (isLoading) return <SkeletonRows rows={4} cols={4} />;
  if (!orgId) return <EmptyState title={t('porg.noorg.title')}>{t('porg.noorg.body')}</EmptyState>;

  return (
    <>
      <div className="toolbar">
        <span className="muted">{membership?.organisation_name}</span>
        <div className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <label htmlFor="porg-period">{t('porg.period.label')}</label>
          <select id="porg-period" className="input input-sm" style={{ width: 'auto' }} value={period} onChange={(e) => setPeriod(e.target.value)}>
            {options.map((p) => (
              <option key={p} value={p}>
                {periodLabel(p)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="stack">
        <LocksCard orgId={orgId} enabled={rights.locks} />
        <ImpactCard orgId={orgId} period={period} enabled={rights.impact} />
        <ExecutionCard orgId={orgId} period={period} enabled={rights.execution} />
        <AdjustmentsCard orgId={orgId} period={period} enabled={rights.adjustments} />
        <MessagingCard orgId={orgId} period={period} enabled={rights.locks} />
      </div>
    </>
  );
}
