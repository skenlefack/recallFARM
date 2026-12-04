import { useEffect, useRef } from 'react';
import type { KeepSubscriptionFields, SubscriptionEffect } from '../../api/types';
import { dateShort } from '../../lib/format';
import { t } from '../../lib/i18n';
import { tOr } from './common';

export interface KeepState {
  keep: boolean;
  reason: string;
}

export const NO_KEEP: KeepState = { keep: false, reason: '' };

/** Vrai quand le geste commercial est coche sans motif lisible (3 a 300 caracteres) : le serveur le refuserait. */
export const keepProblem = (k: KeepState): boolean => k.keep && (k.reason.trim().length < 3 || k.reason.trim().length > 300);

/** Champs du corps de remboursement : `keep_reason` n'est envoye que si la case est cochee (le serveur l'interdit sinon). */
export const keepFields = (k: KeepState): KeepSubscriptionFields => (k.keep ? { keep_subscription: true, keep_reason: k.reason.trim() } : {});

/**
 * Geste commercial des dialogues de remboursement (Q-PAY-29, W-A02-11) : case decochee par defaut, motif obligatoire si cochee.
 * Dit en une phrase ce qui se passe par defaut : la periode payee est retiree de l'abonnement.
 */
export default function KeepSubscription({ value, onChange, showError, serverError, idPrefix }: { value: KeepState; onChange: (v: KeepState) => void; showError: boolean; serverError?: string; idPrefix: string }) {
  const bad = showError && keepProblem(value);
  // le motif apparait quand on coche : le focus l'y suit (pas a l'ouverture de la fenetre)
  const area = useRef<HTMLTextAreaElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else if (value.keep) area.current?.focus();
  }, [value.keep]);
  const err = bad ? t('padm.keep.reason.bad') : serverError;
  return (
    <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
      <p className="muted small" id={`${idPrefix}-keep-default`}>
        {t('padm.keep.default')}
      </p>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <input type="checkbox" checked={value.keep} aria-describedby={`${idPrefix}-keep-default`} onChange={(e) => onChange({ keep: e.target.checked, reason: e.target.checked ? value.reason : '' })} /> {t('padm.keep.check')}
      </label>
      {value.keep && (
        <div className="field">
          <label htmlFor={`${idPrefix}-keep-reason`}>{t('padm.keep.reason')}</label>
          <textarea id={`${idPrefix}-keep-reason`} ref={area} className="input" rows={2} maxLength={300} value={value.reason} onChange={(e) => onChange({ ...value, reason: e.target.value })} aria-invalid={!!err} aria-describedby={`${idPrefix}-keep-reason-help`} />
          <span id={`${idPrefix}-keep-reason-help`} className={err ? 'field-err' : 'muted small'}>
            {err ?? t('padm.keep.reason.help')}
          </span>
        </div>
      )}
    </fieldset>
  );
}

/**
 * Phrase decrivant l'effet d'un remboursement sur l'abonnement (subscription_effect). `refundedAt` : instant du remboursement,
 * pour distinguer « jusqu'au <date> » (reste dans le futur) du retour a la formule gratuite (expires_after = instant du remboursement).
 */
export function effectText(e: SubscriptionEffect, refundedAt?: string | null): string {
  if (e.kind === 'droits_retires') {
    const after = e.expires_after ? Date.parse(e.expires_after) : NaN;
    const at = refundedAt ? Date.parse(refundedAt) : Date.now();
    return !Number.isNaN(after) && after > at ? t('padm.effect.droits_retires', { date: dateShort(e.expires_after) }) : t('padm.effect.droits_retires.free');
  }
  return tOr(`padm.effect.${e.kind}`, t('padm.effect.unknown'), { reason: e.reason ?? '—' });
}
