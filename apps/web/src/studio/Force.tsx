/**
 * Forcage de l'erreur « type d'entite retire ou change d'espece » (ENGINES.md §4.5, RG-PAR-04, R-SPEC-10).
 * - ForceBox : case « forcer » + motif, en publication comme en retour arriere ;
 * - ForceRequestPanel : la demande enregistree (motif, sujets par type, demandeur, date), a lire AVANT d'approuver.
 */
import { useId } from 'react';
import { ApiError } from '../api/client';
import type { ForceRequestView, ValidationIssue } from '../api/types';
import { dateTime } from '../lib/format';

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

export function subjectsText(subjects: Record<string, number>): string {
  const parts = Object.entries(subjects).map(([type, n]) => `${n} ${type}`);
  return parts.length ? parts.join(', ') : 'aucun sujet compté';
}

export interface ForceState {
  on: boolean;
  reason: string;
}

export function ForceBox({ forcible, counts, value, onChange }: { forcible: ValidationIssue[]; counts?: Record<string, number>; value: ForceState; onChange: (v: ForceState) => void }) {
  const id = useId();
  if (!forcible.length) return null;
  const bad = value.on && !validForceReason(value.reason);
  return (
    <fieldset className="stack force-box" style={{ border: '1px solid var(--line, #d9dee5)', borderRadius: 10, padding: 12, margin: '12px 0 0', gap: 8 }}>
      <legend style={{ fontSize: 13, fontWeight: 600, padding: '0 6px' }}>Type d'entité retiré ou changé d'espèce</legend>
      <ul className="help-list">
        {forcible.map((f) => (
          <li key={f.path}>
            <span className="mono">{f.path}</span> : {f.message}
          </li>
        ))}
      </ul>
      {counts && Object.keys(counts).length > 0 && <p className="muted small">Sujets concernés : {subjectsText(counts)}.</p>}
      <label className="method">
        <input type="checkbox" checked={value.on} onChange={(e) => onChange({ ...value, on: e.target.checked })} />
        Forcer malgré cette erreur
      </label>
      <p className="muted small">
        Le forçage n'est accepté qu'avec l'approbation d'une autre personne, de rôle relecteur, donnée après votre demande. Sans elle, la demande est enregistrée et l'action reste refusée.
      </p>
      {value.on && (
        <div className="field">
          <label htmlFor={`${id}-reason`}>Motif du forçage ({FORCE_REASON_MIN} à {FORCE_REASON_MAX} caractères)</label>
          <textarea
            id={`${id}-reason`}
            className="input"
            value={value.reason}
            maxLength={FORCE_REASON_MAX}
            aria-invalid={bad}
            aria-describedby={bad ? `${id}-err` : undefined}
            onChange={(e) => onChange({ ...value, reason: e.target.value })}
          />
          {bad && (
            <p id={`${id}-err`} className="form-error" role="alert">
              Le motif doit faire au moins {FORCE_REASON_MIN} caractères.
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
    <section className="notice notice-warn force-request" aria-label="Demande de forçage">
      <b>Demande de forçage à examiner avant d'approuver</b>
      <ul className="help-list" style={{ margin: '8px 0' }}>
        <li>
          <b>Motif</b> : « {request.reason} »
        </li>
        <li>
          <b>Sujets concernés</b> : {subjectsText(request.subjects)}
        </li>
        <li>
          <b>Demandeur</b> : {request.requested_by ? (mine ? 'vous' : <span className="mono">{request.requested_by}</span>) : 'inconnu'}
        </li>
        <li>
          <b>Date</b> : {dateTime(request.at)}
        </li>
      </ul>
      <p className="small">
        Seule une approbation donnée après cette demande, par une autre personne que son auteur, lève l'erreur et autorise le forçage. Une approbation donnée avant ne compte pas ; si le motif ou les types forcés changent, une nouvelle demande est à approuver.
      </p>
    </section>
  );
}
