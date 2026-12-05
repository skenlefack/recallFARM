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
export default function KeepSubscription({ value, onChange, showError, serverError, idPrefix, readOnly }: { value: KeepState; onChange: (v: KeepState) => void; showError: boolean; serverError?: string; idPrefix: string; readOnly?: boolean }) {
  const bad = !readOnly && showError && keepProblem(value);
  // le motif apparait quand on coche : le focus l'y suit (pas a l'ouverture de la fenetre)
  const area = useRef<HTMLTextAreaElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else if (value.keep) area.current?.focus();
  }, [value.keep]);
  const err = bad ? t('padm.keep.reason.bad') : serverError;
  if (readOnly) {
    // relance : le choix enregistre a la premiere demande est montre, pas modifiable, et n'est pas renvoye (0.6.3)
    return (
      <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }} data-keep-readonly="true">
        <p className="muted small" id={`${idPrefix}-keep-default`}>
          {t('padm.keep.recorded')}
        </p>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={value.keep} disabled aria-describedby={`${idPrefix}-keep-default`} readOnly /> {t('padm.keep.check')}
        </label>
        {value.keep && <p className="small">{t('padm.keep.recorded.reason', { reason: value.reason || '—' })}</p>}
      </fieldset>
    );
  }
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

/** Phrase decrivant l'effet d'un remboursement sur l'abonnement : `kind` et `rights_until` tels que recus, sans comparer de dates. */
export function effectText(e: SubscriptionEffect): string {
  if (e.kind === 'droits_retires_jusqu_au') return t('padm.effect.droits_retires_jusqu_au', { date: e.rights_until ? dateShort(e.rights_until) : '—' });
  return tOr(`padm.effect.${e.kind}`, t('padm.effect.unknown'), { reason: e.reason ?? '—', date: e.rights_until ? dateShort(e.rights_until) : '—' });
}

/** Choix enregistre d'un remboursement (refund.keep_subscription, keep_reason) sous forme d'etat de la case. */
export const recordedKeep = (r: { keep_subscription?: boolean; keep_reason?: string | null } | null | undefined): KeepState => ({ keep: r?.keep_subscription === true, reason: r?.keep_reason ?? '' });

/** Phrase du choix enregistre, pour la fiche et pour le 409 PAY-REFUND-KEEP-CHANGED. */
export const choiceText = (k: KeepState): string => (k.keep ? t('padm.keep.choice.kept', { reason: k.reason || '—' }) : t('padm.keep.choice.removed'));
