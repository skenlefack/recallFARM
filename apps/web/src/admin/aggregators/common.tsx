import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, errorMessage } from '../../api/client';
import type { AggregatorState, BreakerState, Health, VersionState } from '../../api/aggregators';
import type { Me } from '../../api/types';
import { Dialog, Pill } from '../../components/ui';
import { t } from '../../lib/i18n';
import './i18n';

type Tone = 'ok' | 'warn' | 'crit' | 'info' | 'neutral' | 'blue';

/** Droits d'apres le fragment : lecture et tests sans argent platform_admin ou ops ; tout le reste platform_admin. */
export function aggregatorRights(me: Me | undefined) {
  const roles: string[] = me?.platform_roles ?? [];
  const admin = roles.includes('platform_admin');
  return { read: admin || roles.includes('ops'), write: admin, test: admin || roles.includes('ops') };
}

const STATE_TONE: Record<AggregatorState, Tone> = { brouillon: 'neutral', actif: 'ok', suspendu: 'crit', archive: 'neutral' };
const VERSION_TONE: Record<VersionState, Tone> = { brouillon: 'neutral', soumise: 'info', approuvee: 'blue', active: 'ok', retiree: 'neutral' };
const BREAKER_TONE: Record<BreakerState, Tone> = { ferme: 'ok', ouvert: 'crit', demi_ouvert: 'warn', inconnu: 'neutral' };

export const AggregatorStatePill = ({ state }: { state: AggregatorState }) => <Pill tone={STATE_TONE[state] ?? 'neutral'}>{tOr(`agg.state.${state}`, t('agg.state.unknown'))}</Pill>;
export const VersionStatePill = ({ state }: { state: VersionState }) => <Pill tone={VERSION_TONE[state] ?? 'neutral'}>{tOr(`agg.vstate.${state}`, t('agg.vstate.unknown'))}</Pill>;

export function HealthCell({ health }: { health: Health }) {
  const detail = health.calls_window ? t('agg.health.detail', { f: String(health.failures_window ?? 0), c: String(health.calls_window) }) : '';
  return (
    <>
      <Pill tone={BREAKER_TONE[health.breaker] ?? 'neutral'}>{tOr(`agg.health.${health.breaker}`, t('agg.health.unknown'))}</Pill>
      {detail && <span className="cell-sub">{detail}</span>}
    </>
  );
}

/** Texte d'une cle i18n dynamique, ou `fallback` si la cle est inconnue (valeur de l'API apparue apres ce client). */
export const tOr = (key: string, fallback: string, vars?: Record<string, string>): string => {
  const v = t(key, vars);
  return v === key ? fallback : v;
};

export const shortId = (id: string | null | undefined) => (id ? id.slice(0, 8) : '—');

/** Message lisible d'une erreur : la regle PAY-* connue est expliquee, sinon le message du serveur. */
export function aggregatorError(e: unknown): string {
  if (e instanceof ApiError && e.rule) {
    const key = `agg.rule.${e.rule}`;
    const msg = t(key);
    if (msg !== key) return msg;
  }
  return errorMessage(e);
}

/** Erreur d'une action : message de la regle, puis erreurs de champs du validateur (R1-R9). */
export function ActionError({ error, hideFields }: { error: unknown; hideFields?: boolean }) {
  if (error == null) return null;
  const fields = hideFields ? undefined : error instanceof ApiError ? error.fields : undefined;
  return (
    <div className="form-error" role="alert">
      <p>{aggregatorError(error)}</p>
      {fields && Object.keys(fields).length > 0 && (
        <ul>
          {Object.entries(fields).map(([k, v]) => (
            <li key={k}>
              <span className="mono">{k}</span> : {v}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Boite de dialogue a motif (arret d'urgence, reprise, activation, renvoi) : texte de 3 a `max` caracteres. */
export function ReasonDialog({
  open,
  title,
  body,
  confirmLabel,
  label,
  help,
  tooShort,
  max = 300,
  danger,
  pending,
  error,
  onConfirm,
  onClose,
  children,
  confirmDisabled,
}: {
  open: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  label: string;
  help: string;
  tooShort: string;
  max?: number;
  danger?: boolean;
  pending: boolean;
  error: unknown;
  onConfirm: (reason: string) => void;
  onClose: () => void;
  /** Contenu en plus du motif (ex. une case a cocher). */
  children?: ReactNode;
  confirmDisabled?: boolean;
}) {
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (open) {
      setReason('');
      setTouched(false);
    }
  }, [open]);
  const short = reason.trim().length < 3;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (short || pending) return;
    onConfirm(reason.trim());
  };
  const formId = 'agg-reason-form';
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="sm"
      title={title}
      description={body}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t('agg.cancel')}
          </button>
          <button type="submit" form={formId} className={danger ? 'btn btn-danger' : 'btn btn-primary'} disabled={pending || confirmDisabled} aria-busy={pending}>
            {pending ? t('agg.busy') : confirmLabel}
          </button>
        </>
      }
    >
      <form id={formId} className="stack" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="agg-reason">{label}</label>
          <textarea id="agg-reason" className="input" rows={3} maxLength={max} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={touched && short} aria-describedby="agg-reason-help" data-autofocus />
          <span id="agg-reason-help" className={touched && short ? 'field-err' : 'muted small'}>
            {touched && short ? tooShort : help}
          </span>
        </div>
        {children}
        <ActionError error={error} />
      </form>
    </Dialog>
  );
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** UUID v4 cree par le client (POST idempotents). */
export { newPaymentId as newId } from '../../lib/payment';
