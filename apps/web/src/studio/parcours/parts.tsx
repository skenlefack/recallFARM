/** Briques communes de la console des parcours : badges, champs, actions de ligne. Texte brut partout (SEC-PARC-19). */
import { useId, type ReactNode } from 'react';
import type { ParcoursStatus, SourceDoc } from '../../api/parcours';
import { t } from '../../lib/i18n';
import './i18n';

const ICON: Record<string, string> = { brouillon: 'M4 12l2-6 6-2-2 6z', en_revision: 'M3 8h10M8 3v10', valide: 'M3 8l3 3 7-7', publie: 'M3 8l3 3 7-7M3 13h10', archive: 'M3 4h10v3H3zM4 7v6h8V7', suspendu: 'M5 3v10M11 3v10' };

export function StatusBadge({ status, suspended }: { status: ParcoursStatus; suspended?: boolean }) {
  const key = suspended ? 'suspendu' : status;
  return (
    <span className={`pc-badge pc-st-${key}`}>
      <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d={ICON[key]} />
      </svg>
      {t(`parc.status.${key}`)}
    </span>
  );
}

/** « a valider » : contour pointille ambre et icone, jamais la couleur seule (SEC-PARC-24). */
export function ToValidate({ n, ai }: { n?: number; ai?: boolean }) {
  const text = n !== undefined ? t('parc.count.toValidate', { n: String(n) }) : t(ai ? 'parc.toValidate.ai' : 'parc.toValidate');
  return (
    <span className="pc-tv" title={t('parc.toValidate.hint')} aria-label={n !== undefined ? t('parc.count.toValidate.aria', { n: String(n) }) : text}>
      <svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
        <path d="M8 2l7 12H1zM8 7v3M8 12v.5" />
      </svg>
      {text}
    </span>
  );
}

/** Petites etiquettes de sources (code de la source) ; « estimation » en pointille ambre. */
export function SourceTags({ ids, sources }: { ids: readonly string[] | undefined; sources: readonly SourceDoc[] | undefined }) {
  if (!ids || ids.length === 0) return <span className="pc-muted">—</span>;
  return (
    <span className="pc-srcs">
      {ids.map((id) => {
        const s = sources?.find((x) => x.code === id);
        const est = s?.kind === 'autre';
        return (
          <span key={id} className={`pc-src${est ? ' pc-src-est' : ''}`} title={s ? `${s.title} · ${s.publisher} ${s.year}` : id}>
            {est && <span className="sr-only">{t('parc.src.est')} </span>}
            {id}
          </span>
        );
      })}
    </span>
  );
}

/* ---------------------------------------------------------------- champs */

interface FieldBase {
  label: string;
  disabled?: boolean;
  hint?: string;
  error?: string;
  wide?: boolean;
}

function Wrap({ id, label, hint, error, wide, children }: FieldBase & { id: string; children: ReactNode }) {
  return (
    <div className={`pc-field${wide ? ' pc-wide' : ''}${error ? ' pc-bad' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && !error && <span className="pc-hint" id={`${id}-h`}>{hint}</span>}
      {error && (
        <span className="pc-err" id={`${id}-e`} role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

export function TextField({ label, value, onChange, disabled, hint, error, wide, mono, maxLength = 2000 }: FieldBase & { value: string; onChange: (v: string) => void; mono?: boolean; maxLength?: number }) {
  const id = useId();
  return (
    <Wrap id={id} label={label} hint={hint} error={error} wide={wide}>
      <input id={id} type="text" className={mono ? 'pc-mono' : undefined} value={value} disabled={disabled} maxLength={maxLength} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-e` : hint ? `${id}-h` : undefined} onChange={(e) => onChange(e.target.value)} />
    </Wrap>
  );
}

/**
 * Champ numerique : conserve ce que l'on tape et ne remonte qu'un nombre valide ; vide = undefined (champ facultatif).
 * `integer` refuse les decimaux (montants et jours : jamais de flottant).
 */
export function NumField({ label, value, onChange, disabled, hint, error, wide, integer, min, max }: FieldBase & { value: number | undefined; onChange: (v: number | undefined) => void; integer?: boolean; min?: number; max?: number }) {
  const id = useId();
  return (
    <Wrap id={id} label={label} hint={hint} error={error} wide={wide}>
      <input
        id={id}
        type="number"
        inputMode={integer ? 'numeric' : 'decimal'}
        step={integer ? 1 : 'any'}
        min={min}
        max={max}
        value={value ?? ''}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-e` : hint ? `${id}-h` : undefined}
        onChange={(e) => {
          const raw = e.target.value;
          if (raw === '') return onChange(undefined);
          const n = Number(raw);
          if (!Number.isFinite(n)) return;
          if (integer && !Number.isInteger(n)) return;
          onChange(n);
        }}
      />
    </Wrap>
  );
}

export function SelectField<T extends string>({ label, value, onChange, options, disabled, hint, error, wide }: FieldBase & { value: T | ''; onChange: (v: T | '') => void; options: { value: T | ''; label: string }[] }) {
  const id = useId();
  return (
    <Wrap id={id} label={label} hint={hint} error={error} wide={wide}>
      <select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as T | '')}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Wrap>
  );
}

export function CheckField({ label, checked, onChange, disabled, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; hint?: string }) {
  const id = useId();
  return (
    <div className="pc-check">
      <input id={id} type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <label htmlFor={id}>{label}</label>
      {hint && <span className="pc-hint">{hint}</span>}
    </div>
  );
}

/* ----------------------------------------------------------- actions de ligne */

function Icon({ d }: { d: string }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  );
}

/** Poignee (souris) + fleches Monter / Descendre (clavier et lecteurs d'ecran) + dupliquer + supprimer. */
export function RowActions({ name, index, total, readOnly, onMove, onDuplicate, onDelete }: { name: string; index: number; total: number; readOnly: boolean; onMove: (dir: -1 | 1) => void; onDuplicate?: () => void; onDelete: () => void }) {
  // `index` et `total` sont ceux de la liste VISIBLE (filtre applique) : les fleches se desactivent en bout de liste visible
  return (
    <span className="pc-actions" role="group" aria-label={name}>
      <span className="pc-handle" aria-hidden="true" title={t('parc.row.reorderHelp')}>
        <Icon d="M5 4h.01M5 8h.01M5 12h.01M11 4h.01M11 8h.01M11 12h.01" />
      </span>
      <button type="button" className="pc-ib" data-move="-1" aria-label={t('parc.row.up', { name })} disabled={readOnly || index === 0} onClick={() => onMove(-1)}>
        <Icon d="M4 10l4-4 4 4" />
      </button>
      <button type="button" className="pc-ib" data-move="1" aria-label={t('parc.row.down', { name })} disabled={readOnly || index === total - 1} onClick={() => onMove(1)}>
        <Icon d="M4 6l4 4 4-4" />
      </button>
      {onDuplicate && (
        <button type="button" className="pc-ib" aria-label={t('parc.row.dup', { name })} disabled={readOnly} onClick={onDuplicate}>
          <Icon d="M5 5h8v8H5zM3 11V3h8" />
        </button>
      )}
      <button type="button" className="pc-ib pc-ib-del" aria-label={t('parc.row.del', { name })} disabled={readOnly} onClick={onDelete}>
        <Icon d="M3 4h10M6 4V2h4v2M5 4l1 9h4l1-9" />
      </button>
    </span>
  );
}

export function Heading({ title, count, toValidate, help, actions, id }: { title: string; count?: number; toValidate?: number; help?: ReactNode; actions?: ReactNode; id: string }) {
  return (
    <div className="pc-sec-head">
      <div>
        <h2 id={id}>
          {title}
          {count !== undefined ? <span className="pc-count"> · {count}</span> : null}
        </h2>
        {help && <p className="pc-muted">{help}</p>}
      </div>
      <div className="pc-sec-actions">
        {toValidate ? <ToValidate n={toValidate} /> : null}
        {actions}
      </div>
    </div>
  );
}
