/**
 * Editeur des metadonnees d'un pack (R-SPEC-10, ENGINES.md §4 et §6) :
 * - pack filiere : `speculations` (liste ordonnee, la premiere est canonique) et `entities` ;
 * - pack pays : `timezone`.
 * Les especes et les maladies proposees viennent des objets `species_profile` et `disease` de la pile : aucune liste ici.
 */
import { useEffect, useId, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { PackContent, PackEntity, ValidationIssue } from '../api/types';
import { t } from '../lib/i18n';

/** Types d'entites du modele de donnees (neutres, ENGINES.md §4) : l'espece vient du pack. */
export const ENTITY_TYPES = ['batch', 'dog', 'animal'] as const;
export const SNAKE = /^[a-z0-9_]{1,50}$/;

/** Normalisation de ENGINES.md §4 : retire U+0020, U+0009, U+000A, U+000D aux deux bouts, puis A-Z -> a-z (ni trim(), ni toLowerCase()). */
export function normalise(s: string): string {
  return s.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, '').replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

export function timezoneKnown(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('fr', { timeZone: tz });
    return true;
  } catch (e) {
    return !(e instanceof RangeError);
  }
}

/** Fuseaux connus du navigateur (liste de suggestions seulement : la validation est celle du serveur). */
function supportedZones(): string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (k: string) => string[] };
  return typeof intl.supportedValuesOf === 'function' ? intl.supportedValuesOf('timeZone') : [];
}

export type Row = { type: string; species: string; disease: string; days: string };

export function rowsOf(entities: Record<string, PackEntity> | undefined): Row[] {
  return Object.entries(entities ?? {}).map(([type, e]) => ({
    type,
    species: e.species ?? '',
    disease: e.validity_rule?.disease ?? '',
    days: e.validity_rule ? String(e.validity_rule.default_every_days) : '',
  }));
}

/** Une ligne est enregistrable quand l'espece est choisie et que la maladie et la duree sont donnees ensemble ou pas du tout. */
export function rowIssue(r: Row): string | null {
  if (!r.species) return t('meta.ent.err.species');
  const days = Number(r.days);
  if (r.disease && !(r.days !== '' && Number.isInteger(days) && days >= 1 && days <= 3650)) return t('meta.ent.err.days');
  if (!r.disease && r.days) return t('meta.ent.err.disease');
  return null;
}

export function entitiesOf(rows: Row[]): Record<string, PackEntity> {
  const out: Record<string, PackEntity> = {};
  for (const r of rows) {
    out[r.type] = r.disease ? { species: r.species, validity_rule: { disease: r.disease, default_every_days: Number(r.days) } } : { species: r.species };
  }
  return out;
}

const underPath = (issues: ValidationIssue[], root: string) => issues.filter((i) => i.path === root || i.path.startsWith(`${root}.`) || i.path.startsWith(`${root}[`));

/** Erreurs du serveur d'une partie de la fiche ; reliees au champ par aria-describedby (les avertissements sont dans le bandeau commun). */
function Issues({ id, errors }: { id: string; errors: ValidationIssue[] }) {
  if (!errors.length) return null;
  return (
    <ul id={id} className="help-list meta-issues">
      {errors.map((e, i) => (
        <li key={i} className="tone-crit">
          <span className="sr-only">{t('meta.issue.error')}</span>
          {e.message} <span className="muted mono small">· {e.path}</span>
        </li>
      ))}
    </ul>
  );
}

interface Props {
  content: PackContent;
  editable: boolean;
  update: (fn: (c: PackContent) => void) => void;
  species: string[];
  diseases: string[];
  i18n: Record<string, string>;
  errors: ValidationIssue[];
  /** Lignes d'entites en cours de saisie, conservees quand on change de section. */
  rowsStore?: MutableRefObject<Row[] | null>;
}

export function MetadataEditor(props: Props) {
  if (props.content.level === 'filiere') {
    return (
      <>
        <SpeculationsEditor {...props} />
        <EntitiesEditor {...props} />
      </>
    );
  }
  if (props.content.level === 'pays') return <CountryMetadata {...props} />;
  return (
    <section className="card" aria-label={t('meta.section')}>
      <p className="muted">{t('meta.other')}</p>
    </section>
  );
}

function SpeculationsEditor({ content, editable, update, errors }: Props) {
  const list = content.speculations ?? [];
  const id = useId();
  const issues = underPath(errors, 'speculations');
  const refocus = useRef<string | null>(null);
  useEffect(() => {
    if (refocus.current) document.getElementById(refocus.current)?.focus();
    refocus.current = null;
  });
  const set = (fn: (l: string[]) => void) =>
    update((c) => {
      const l = [...(c.speculations ?? [])];
      fn(l);
      c.speculations = l;
    });
  // le focus suit l'element deplace (la liste est indexee par position)
  const move = (i: number, to: number, dir: 'up' | 'down') => {
    refocus.current = `${id}-${dir}-${to}`;
    set((l) => void l.splice(Math.min(i, to), 2, l[Math.max(i, to)], l[Math.min(i, to)]));
  };
  return (
    <section className="card meta-card" aria-labelledby={`${id}-t`} aria-describedby={issues.length ? `${id}-issues` : undefined}>
      <h2 id={`${id}-t`} className="card-title">
        {t('meta.spec.title')}
      </h2>
      <p className="muted small">{t('meta.spec.help')}</p>
      {list.length === 0 && <p className="muted">{t('meta.spec.empty')}</p>}
      <ol className="stack" style={{ listStyle: 'none', padding: 0, gap: 8 }}>
        {list.map((alias, i) => {
          const bad = alias !== '' && !SNAKE.test(alias);
          return (
            <li key={i} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <label className="sr-only" htmlFor={`${id}-in-${i}`}>
                {t('meta.spec.label', { n: String(i + 1) })}
                {i === 0 ? t('meta.spec.canonicalSuffix') : ''}
              </label>
              <input
                id={`${id}-in-${i}`}
                className="input mono"
                value={alias}
                disabled={!editable}
                aria-invalid={bad}
                aria-describedby={bad ? `${id}-bad-${i}` : undefined}
                onChange={(e) => {
                  const v = e.target.value;
                  set((l) => void (l[i] = v));
                }}
                onBlur={(e) => {
                  const v = e.target.value;
                  if (normalise(v) !== v) set((l) => void (l[i] = normalise(v)));
                }}
              />
              {i === 0 && <span className="chip chip-ok">{t('meta.spec.canonical')}</span>}
              {editable && (
                <>
                  <button id={`${id}-up-${i}`} type="button" className="btn btn-ghost btn-sm" disabled={i === 0} onClick={() => move(i, i - 1, 'up')} aria-label={t('meta.spec.up', { name: alias || String(i + 1) })}>
                    ↑
                  </button>
                  <button id={`${id}-down-${i}`} type="button" className="btn btn-ghost btn-sm" disabled={i === list.length - 1} onClick={() => move(i, i + 1, 'down')} aria-label={t('meta.spec.down', { name: alias || String(i + 1) })}>
                    ↓
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => set((l) => void l.splice(i, 1))} aria-label={t('meta.spec.remove', { name: alias || String(i + 1) })}>
                    ×
                  </button>
                </>
              )}
              {bad && (
                <span id={`${id}-bad-${i}`} className="tone-crit small">
                  {t('meta.spec.bad')}
                </span>
              )}
            </li>
          );
        })}
      </ol>
      {editable && (
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => set((l) => void l.push(''))} disabled={list.length >= 50}>
          {t('meta.spec.add')}
        </button>
      )}
      <Issues id={`${id}-issues`} errors={issues} />
    </section>
  );
}

function EntitiesEditor({ content, editable, update, species, diseases, i18n, errors, rowsStore }: Props) {
  const [rows, setRowsState] = useState<Row[]>(() => rowsStore?.current ?? rowsOf(content.entities));
  const id = useId();
  const issues = underPath(errors, 'entities');
  const incomplete = useMemo(() => rows.some((r) => rowIssue(r)), [rows]);
  const label = (code: string) => i18n[code] ?? code;
  const setRows = (next: Row[]) => {
    setRowsState(next);
    if (rowsStore) rowsStore.current = next;
  };
  const commit = (next: Row[]) => {
    setRows(next);
    if (next.every((r) => !rowIssue(r))) {
      update((c) => {
        c.entities = entitiesOf(next);
      });
    }
  };
  const patch = (i: number, p: Partial<Row>) => commit(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const free = ENTITY_TYPES.filter((x) => !rows.some((r) => r.type === x));
  const opts = (all: string[], cur: string) => (cur && !all.includes(cur) ? [...all, cur] : all);
  return (
    <section className="card meta-card" aria-labelledby={`${id}-t`} aria-describedby={issues.length ? `${id}-issues` : undefined}>
      <h2 id={`${id}-t`} className="card-title">
        {t('meta.ent.title')}
      </h2>
      <p className="muted small">{t('meta.ent.help')}</p>
      {rows.length === 0 && <p className="muted">{t('meta.ent.empty')}</p>}
      {rows.map((r, i) => {
        const msg = rowIssue(r);
        const m = msg ? `${id}-msg-${i}` : undefined;
        return (
          <fieldset key={r.type} className="stack" style={{ border: '1px solid var(--line, #d9dee5)', borderRadius: 10, padding: 12, margin: '0 0 10px' }}>
            <legend className="mono" style={{ padding: '0 6px' }}>
              {r.type}
            </legend>
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              <div className="field">
                <label htmlFor={`${id}-sp-${i}`}>{t('meta.ent.species')}</label>
                <select id={`${id}-sp-${i}`} className="input" value={r.species} disabled={!editable} aria-invalid={!r.species} aria-describedby={!r.species ? m : undefined} onChange={(e) => patch(i, { species: e.target.value })}>
                  <option value="">{t('meta.ent.choose')}</option>
                  {opts(species, r.species).map((x) => (
                    <option key={x} value={x}>
                      {label(x)} ({x})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor={`${id}-di-${i}`}>{t('meta.ent.disease')}</label>
                <select id={`${id}-di-${i}`} className="input" value={r.disease} disabled={!editable} onChange={(e) => patch(i, { disease: e.target.value, days: e.target.value ? r.days : '' })}>
                  <option value="">{t('meta.ent.none')}</option>
                  {opts(diseases, r.disease).map((x) => (
                    <option key={x} value={x}>
                      {label(x)} ({x})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor={`${id}-dd-${i}`}>{t('meta.ent.days')}</label>
                <input
                  id={`${id}-dd-${i}`}
                  className="input"
                  type="number"
                  min={1}
                  max={3650}
                  step={1}
                  inputMode="numeric"
                  value={r.days}
                  disabled={!editable || !r.disease}
                  aria-invalid={!!r.species && !!msg}
                  aria-describedby={r.species ? m : undefined}
                  onChange={(e) => patch(i, { days: e.target.value })}
                />
              </div>
            </div>
            {msg && (
              <p id={m} className="tone-warn small" role="status">
                {t('meta.ent.unsaved', { msg })}
              </p>
            )}
            {editable && (
              <button type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => commit(rows.filter((_, j) => j !== i))}>
                {t('meta.ent.remove', { type: r.type })}
              </button>
            )}
          </fieldset>
        );
      })}
      {editable && free.length > 0 && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {free.map((x) => (
            <button key={x} type="button" className="btn btn-ghost btn-sm" onClick={() => setRows([...rows, { type: x, species: '', disease: '', days: '' }])}>
              {t('meta.ent.add', { type: x })}
            </button>
          ))}
        </div>
      )}
      {incomplete && <p className="muted small">{t('meta.ent.incomplete')}</p>}
      <Issues id={`${id}-issues`} errors={issues} />
    </section>
  );
}

function CountryMetadata({ content, editable, update, errors }: Props) {
  const tz = content.timezone ?? '';
  const id = useId();
  const known = supportedZones();
  const bad = tz !== '' && !timezoneKnown(tz);
  const issues = underPath(errors, 'timezone');
  const described = [bad ? `${id}-bad` : '', issues.length ? `${id}-issues` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <section className="card meta-card" aria-labelledby={`${id}-t`}>
      <h2 id={`${id}-t`} className="card-title">
        {t('meta.tz.title')}
      </h2>
      <p className="muted small">{t('meta.tz.help')}</p>
      <div className="field">
        <label htmlFor={`${id}-in`}>{t('meta.tz.title')}</label>
        <input
          id={`${id}-in`}
          className="input mono"
          list={`${id}-list`}
          value={tz}
          disabled={!editable}
          aria-invalid={bad || issues.length > 0}
          aria-describedby={described}
          onChange={(e) => {
            const v = e.target.value.trim();
            update((c) => {
              if (v) c.timezone = v;
              else delete c.timezone;
            });
          }}
        />
        <datalist id={`${id}-list`}>
          {known.map((z) => (
            <option key={z} value={z} />
          ))}
        </datalist>
        {bad && (
          <p id={`${id}-bad`} className="form-error">
            {t('meta.tz.bad')}
          </p>
        )}
      </div>
      <Issues id={`${id}-issues`} errors={issues} />
    </section>
  );
}
