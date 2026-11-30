/**
 * Forcage de l'erreur « type d'entite retire ou change d'espece » (ENGINES.md §4.5, RG-PAR-04, R-SPEC-10).
 * - useForce + ForceBox : case « forcer » + motif, en publication comme en retour arriere ;
 * - ForceRequestPanel : la demande enregistree (motif, sujets par type, demandeur, date), a lire AVANT d'approuver.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { ApiError } from '../api/client';
import type { ForceRequestView, ValidationIssue } from '../api/types';
import { dateTime } from '../lib/format';
import { t } from '../lib/i18n';

export const FORCE_REASON_MIN = 10;
export const FORCE_REASON_MAX = 1000;

export const validForceReason = (reason: string): boolean => {
  const n = reason.trim().length;
  return n >= FORCE_REASON_MIN && n <= FORCE_REASON_MAX;
};

/** `error.details.force_request` du 422 RG-PAR-04 (publication, retour arriere), sinon null. */
export function forceRequestOf(e: unknown): ForceRequestView | null {
  if (!(e instanceof ApiError)) return null;
  const f = e.details?.force_request;
  return f && typeof f === 'object' ? (f as ForceRequestView) : null;
}

/** `error.details.forcible` du 422 RG-PAR-01 : erreurs que `force_entities` peut lever. */
export function forcibleOf(e: unknown): ValidationIssue[] {
  if (!(e instanceof ApiError)) return [];
  const f = e.details?.forcible;
  return Array.isArray(f) ? (f as ValidationIssue[]) : [];
}

/** « 41 chiens, 2 lots » : libelle du type du modele de donnees, jamais le code. */
export function subjectsText(subjects: Record<string, number>): string {
  const parts = Object.entries(subjects).map(([type, n]) => {
    const key = `entity.type.${type}`;
    const label = t(key);
    return `${n} ${label === key ? type : label}`;
  });
  return parts.length ? parts.join(', ') : t('entity.none');
}

export interface ForceState {
  on: boolean;
  reason: string;
}

/**
 * Etat du forcage d'un dialogue. La case n'est cochee d'office, avec le motif de la demande, que si la demande est celle de
 * l'utilisateur connecte (une nouvelle demande naitrait du moindre changement) ; sinon elle est vide et la demande d'un autre
 * se lit en lecture seule (`theirs`). L'etat repart de zero a chaque ouverture, jamais pendant la saisie ; `payload` n'existe
 * que si la case est visible.
 */
export function useForce(open: boolean, request: ForceRequestView | null | undefined, known: ValidationIssue[], meId?: string) {
  const mine = (r: ForceRequestView | null | undefined) => (r && meId && r.requested_by === meId ? r : null);
  const initial = (r: ForceRequestView | null | undefined): ForceState => ({ on: !!mine(r), reason: mine(r)?.reason ?? '' });
  const [value, setValue] = useState<ForceState>(() => initial(request));
  const [seen, setSeen] = useState<ValidationIssue[]>([]);
  const latest = useRef({ request, initial });
  latest.current = { request, initial };
  useEffect(() => {
    // seule l'ouverture reinitialise : un rechargement de la demande ne touche pas au motif en cours de saisie
    if (open) setValue(latest.current.initial(latest.current.request));
  }, [open]);
  const forcible = [...known, ...seen.filter((f) => !known.some((k) => k.path === f.path))];
  const visible = forcible.length > 0;
  return {
    value,
    setValue,
    forcible,
    /** Demande faite par une autre personne : a afficher en lecture seule. */
    theirs: request && !mine(request) ? request : null,
    /** La case est cochee, visible et le motif valide. */
    payload: visible && value.on && validForceReason(value.reason) ? { reason: value.reason.trim() } : undefined,
    /** Case cochee sans motif valide : l'action reste desactivee. */
    blocked: visible && value.on && !validForceReason(value.reason),
    /** Retient la liste forcable d'un 422 (le 422 RG-PAR-04 reel n'en porte pas). */
    remember: (e: unknown) => {
      const f = forcibleOf(e);
      if (f.length) setSeen(f);
    },
  };
}

export function ForceBox({ forcible, counts, value, onChange }: { forcible: ValidationIssue[]; counts?: Record<string, number>; value: ForceState; onChange: (v: ForceState) => void }) {
  const id = useId();
  if (!forcible.length) return null;
  const bad = value.on && !validForceReason(value.reason);
  return (
    <fieldset className="stack force-box" style={{ border: '1px solid var(--line, #d9dee5)', borderRadius: 10, padding: 12, margin: '12px 0 0', gap: 8 }}>
      <legend style={{ fontSize: 13, fontWeight: 600, padding: '0 6px' }}>{t('force.box.legend')}</legend>
      <ul className="help-list">
        {forcible.map((f) => (
          <li key={f.path}>
            <span className="mono">{f.path}</span> : {f.message}
          </li>
        ))}
      </ul>
      {counts && Object.keys(counts).length > 0 && <p className="muted small">{t('force.box.subjects', { subjects: subjectsText(counts) })}</p>}
      <label className="method">
        <input type="checkbox" checked={value.on} onChange={(e) => onChange({ ...value, on: e.target.checked })} />
        {t('force.box.check')}
      </label>
      <p className="muted small">{t('force.box.rule')}</p>
      {value.on && (
        <div className="field">
          <label htmlFor={`${id}-reason`}>{t('force.box.reason', { min: String(FORCE_REASON_MIN), max: String(FORCE_REASON_MAX) })}</label>
          <textarea
            id={`${id}-reason`}
            className="input"
            value={value.reason}
            maxLength={FORCE_REASON_MAX}
            aria-invalid={bad}
            aria-describedby={`${id}-new${bad ? ` ${id}-err` : ''}`}
            onChange={(e) => onChange({ ...value, reason: e.target.value })}
          />
          <p id={`${id}-new`} className="muted small">
            {t('force.box.newRequest')}
          </p>
          {bad && (
            <p id={`${id}-err`} className="form-error" role="alert">
              {t('force.box.reasonBad', { min: String(FORCE_REASON_MIN) })}
            </p>
          )}
        </div>
      )}
    </fieldset>
  );
}

export function ForceRequestPanel({ request, meId }: { request: ForceRequestView; meId?: string }) {
  const mine = !!meId && request.requested_by === meId;
  return (
    <section className="notice notice-warn force-request" aria-label={t('force.req.aria')}>
      <b>{t('force.req.title')}</b>
      <ul className="help-list" style={{ margin: '8px 0' }}>
        <li>
          <b>{t('force.req.reason')}</b> : « {request.reason} »
        </li>
        <li>
          <b>{t('force.req.subjects')}</b> : {subjectsText(request.subjects)}
        </li>
        <li>
          <b>{t('force.req.by')}</b> : {request.requested_by ? (mine ? t('force.req.me') : <span className="mono">{request.requested_by}</span>) : t('force.req.unknown')}
        </li>
        <li>
          <b>{t('force.req.at')}</b> : {dateTime(request.at)}
        </li>
      </ul>
      <p className="small">{t('force.req.rule')}</p>
    </section>
  );
}
