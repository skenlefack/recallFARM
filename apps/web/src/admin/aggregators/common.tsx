import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, errorMessage } from '../../api/client';
import type { AggregatorState, BreakerState, CountryMethods, Health, VersionState } from '../../api/aggregators';
import type { Me } from '../../api/types';
import { Dialog, Pill } from '../../components/ui';
import { getLocale, t } from '../../lib/i18n';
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

/** Nom d'un pays donne par le navigateur (jamais ecrit ici) ; un code qu'il ne connait pas reste tel quel. */
const regionNames = new Map<string, Intl.DisplayNames | null>();
export function countryName(code: string): string {
  const loc = getLocale();
  if (!regionNames.has(loc)) {
    try {
      regionNames.set(loc, new Intl.DisplayNames([loc], { type: 'region' })); // un Intl.DisplayNames par langue, pas un par appel
    } catch {
      regionNames.set(loc, null);
    }
  }
  try {
    return regionNames.get(loc)?.of(code) ?? code;
  } catch {
    return code; // code de region que le navigateur ne connait pas
  }
}

/** Libelle du moyen tire du pack (celui du pays s'il est donne, sinon le premier pack qui le connait) ; a defaut le code lisible. */
export function methodLabel(countries: CountryMethods[], method: string, country?: string | null): string {
  const inCountry = country ? countries.find((c) => c.country === country)?.methods.find((m) => m.code === method) : undefined;
  const any = inCountry ?? countries.flatMap((c) => c.methods).find((m) => m.code === method);
  return any?.label ?? methodText(method);
}

/** Code lisible : « agregateur_cm » -> « Agregateur cm ». Dernier repli, jamais un code brut. */
export const humanize = (code: string): string => {
  const w = code.replace(/[_-]+/g, ' ').trim();
  return w ? w[0].toUpperCase() + w.slice(1) : '—';
};

/** Moyen dont aucun pack a portee ne donne le libelle : le code rendu lisible (« orange_money » -> « Orange money »), jamais un libelle invente. */
export const methodText = (code: string): string => humanize(code);

/** Libelle humain suivi du nom technique en texte secondaire, seulement s'il en differe (composant partage). */
export function TechName({ label, code }: { label: string; code: string }) {
  return (
    <>
      <strong>{label}</strong>
      {norm(label) !== norm(code) && <span className="muted small mono"> ({code})</span>}
    </>
  );
}

export const norm = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, '');
/** Libelle humain suivi du nom technique entre parentheses, seulement s'il en differe. */
export const withTech = (label: string, code: string): string => (norm(label) === norm(code) ? label : `${label} (${code})`);

/** Texte lisible d'une cle « pays:moyen » : « Tous les pays · <moyen> » ou « <pays> · <moyen> », libelle du moyen tire des packs. */
export function coverageLabel(key: string, countries: CountryMethods[] = []): string {
  const i = key.indexOf(':');
  const country = key.slice(0, i);
  const method = methodLabel(countries, key.slice(i + 1), country === '*' ? null : country);
  return country === '*' ? t('route.cover.all', { method }) : t('route.cover.one', { country: countryName(country), method });
}

/** Auteur d'une ligne de journal : le nom si l'API le donne, sinon « un administrateur » et un identifiant court ; sans auteur, le systeme. */
export const actorText = (id: string | null | undefined, name?: string | null): string => (name ? t('agg.actor.named', { name }) : id ? t('agg.actor.admin', { id: id.slice(0, 8) }) : t('agg.journal.system'));

export const shortId = (id: string | null | undefined) => (id ? id.slice(0, 8) : '—');

/** Delai conseille avant un nouvel essai, en secondes : en-tete Retry-After, sinon details.retry_after_s, sinon null. */
export function retrySeconds(e: unknown): number | null {
  if (!(e instanceof ApiError)) return null;
  if (e.retryAfterMs) return Math.ceil(e.retryAfterMs / 1000);
  const d = e.details?.retry_after_s;
  return typeof d === 'number' && d > 0 ? Math.ceil(d) : null;
}

/** Fenetre du fragment (5 tests par minute) : delai de repli quand le serveur n'en donne aucun. */
export const TEST_RATE_WINDOW_S = 60;

/**
 * Message lisible d'une erreur : la regle PAY-* connue est expliquee (texte propre a `details.reason` si le serveur en donne
 * un, ex. PAY-AGG-TEST-KIND / redirection), sinon le message du serveur.
 */
export function aggregatorError(e: unknown): string {
  if (e instanceof ApiError && e.rule) {
    const reason = typeof e.details?.reason === 'string' ? e.details.reason : '';
    const vars = e.rule === 'PAY-AGG-TEST-RATE' ? { n: String(retrySeconds(e) ?? TEST_RATE_WINDOW_S) } : undefined;
    for (const key of reason ? [`agg.rule.${e.rule}.${reason}`, `agg.rule.${e.rule}`] : [`agg.rule.${e.rule}`]) {
      const msg = t(key, vars);
      if (msg !== key) return msg;
    }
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
