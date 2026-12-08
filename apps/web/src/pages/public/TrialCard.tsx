import { Link } from 'react-router';
import type { Plan, TrialOffer } from '../../api/types';
import { money } from '../../lib/format';
import { ensureTrialTexts } from '../../lib/i18n-trial';
import { t } from '../../lib/i18n';
import { priceOf } from '../../lib/plans';

ensureTrialTexts();

/** Lignes de quotas : la valeur vient toujours du pack ; un quota sans libelle (cle trial.q.<code>) n'est pas affiche. */
function quotaLines(quotas: Record<string, number>): string[] {
  const out: string[] = [];
  for (const [code, n] of Object.entries(quotas)) {
    const key = code === 'farms' ? (n === 1 ? 'trial.q.farms.one' : 'trial.q.farms.many') : code === 'cameras' && n === 0 ? 'trial.q.cameras.none' : `trial.q.${code}`;
    const label = t(key, { n: String(n) });
    if (label !== key) out.push(label);
  }
  return out;
}

/** Carte « Essai gratuit {n} jours » : duree, formule, quotas et prix viennent de GET /plans (jamais du code). */
export function TrialCard({ trial, plans, currency, loading }: { trial: TrialOffer | null | undefined; plans: Plan[] | undefined; currency: string | undefined; loading: boolean }) {
  if (loading) {
    return (
      <article className="plan" aria-busy="true" aria-label={t('trial.title.na')}>
        <h3>{t('trial.title.na')}</h3>
        <div className="price">
          <span className="price-skel" />
        </div>
      </article>
    );
  }
  if (!trial) return null; // pas d'essai dans le pack, ou API injoignable : on n'invente rien
  const n = String(trial.duration_days);
  const ref = plans?.find((p) => p.code === trial.plan);
  const p = priceOf(ref, trial.plan, 'monthly', currency);
  const priceLine = typeof p.amount === 'number' && p.amount > 0 && p.currency ? t('trial.price', { n, price: money(p.amount, p.currency) }) : t('trial.price.free', { n });
  return (
    <article className="plan plan-trial">
      <h3>{t('trial.title', { n })}</h3>
      <p className="trial-price">{priceLine}</p>
      <ul>
        <li>{t('trial.all', { plan: ref?.name ?? trial.plan })}</li>
        {quotaLines(trial.quotas).map((l) => (
          <li key={l}>{l}</li>
        ))}
        <li>{t('trial.nocard')}</li>
      </ul>
      <Link to="/inscription" className="pill pill-lime">
        {t('trial.cta')}
      </Link>
    </article>
  );
}
