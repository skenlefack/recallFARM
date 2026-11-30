/**
 * Editeur des metadonnees d'un pack (R-SPEC-10, ENGINES.md §4 et §6) :
 * - pack filiere : `speculations` (liste ordonnee, la premiere est canonique) et `entities` ;
 * - pack pays : `timezone`.
 * Les especes et les maladies proposees viennent des objets `species_profile` et `disease` de la pile : aucune liste ici.
 */
import { useId, useMemo, useState } from 'react';
import type { PackContent, PackEntity, ValidationIssue } from '../api/types';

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
  if (!r.species) return "Choisissez l'espèce.";
  const days = Number(r.days);
  if (r.disease && !(r.days !== '' && Number.isInteger(days) && days >= 1 && days <= 3650)) return 'Durée de validité : un nombre entier de jours entre 1 et 3650.';
  if (!r.disease && r.days) return 'Choisissez la maladie, ou videz la durée.';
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

function Issues({ errors, warnings }: { errors: ValidationIssue[]; warnings: ValidationIssue[] }) {
  if (!errors.length && !warnings.length) return null;
  return (
    <ul className="help-list meta-issues">
      {errors.map((e, i) => (
        <li key={`e${i}`} className="tone-crit">
          <span className="sr-only">Erreur : </span>
          {e.message} <span className="muted mono small">· {e.path}</span>
        </li>
      ))}
      {warnings.map((e, i) => (
        <li key={`w${i}`} className="tone-warn">
          <span className="sr-only">Avertissement : </span>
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
  warnings: ValidationIssue[];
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
    <section className="card" aria-label="Métadonnées">
      <p className="muted">Les spéculations, les entités et le fuseau horaire se déclarent dans un pack filière ou un pack pays.</p>
    </section>
  );
}

function SpeculationsEditor({ content, editable, update, errors, warnings }: Props) {
  const list = content.speculations ?? [];
  const set = (fn: (l: string[]) => void) =>
    update((c) => {
      const l = [...(c.speculations ?? [])];
      fn(l);
      c.speculations = l;
    });
  return (
    <section className="card meta-card" aria-labelledby="meta-spec">
      <h2 id="meta-spec" className="card-title">
        Spéculations
      </h2>
      <p className="muted small">Les noms sous lesquels les exploitations déclarent cette filière. Le premier est le nom canonique : c'est lui qu'affichent les filtres.</p>
      {list.length === 0 && <p className="muted">Aucune spéculation : une nouvelle version de filière doit en déclarer au moins une.</p>}
      <ol className="stack" style={{ listStyle: 'none', padding: 0, gap: 8 }}>
        {list.map((alias, i) => {
          const bad = alias !== '' && !SNAKE.test(alias);
          return (
            <li key={i} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <label className="sr-only" htmlFor={`spec-${i}`}>
                Spéculation {i + 1}
                {i === 0 ? ' (canonique)' : ''}
              </label>
              <input
                id={`spec-${i}`}
                className="input mono"
                value={alias}
                disabled={!editable}
                aria-invalid={bad}
                onChange={(e) => {
                  const v = e.target.value;
                  set((l) => void (l[i] = v));
                }}
                onBlur={(e) => {
                  const v = e.target.value;
                  if (normalise(v) !== v) set((l) => void (l[i] = normalise(v)));
                }}
              />
              {i === 0 && <span className="chip chip-ok">canonique</span>}
              {editable && (
                <>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={i === 0} onClick={() => set((l) => void l.splice(i - 1, 2, l[i], l[i - 1]))} aria-label={`Monter la spéculation ${alias || i + 1}`}>
                    ↑
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={i === list.length - 1} onClick={() => set((l) => void l.splice(i, 2, l[i + 1], l[i]))} aria-label={`Descendre la spéculation ${alias || i + 1}`}>
                    ↓
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => set((l) => void l.splice(i, 1))} aria-label={`Retirer la spéculation ${alias || i + 1}`}>
                    Retirer
                  </button>
                </>
              )}
              {bad && <span className="tone-crit small">minuscules, chiffres et _ (50 caractères au plus)</span>}
            </li>
          );
        })}
      </ol>
      {editable && (
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => set((l) => void l.push(''))} disabled={list.length >= 50}>
          Ajouter une spéculation
        </button>
      )}
      <Issues errors={underPath(errors, 'speculations')} warnings={underPath(warnings, 'speculations')} />
    </section>
  );
}

function EntitiesEditor({ content, editable, update, species, diseases, i18n, errors, warnings }: Props) {
  const [rows, setRows] = useState<Row[]>(() => rowsOf(content.entities));
  const id = useId();
  const incomplete = useMemo(() => rows.some((r) => rowIssue(r)), [rows]);
  const label = (code: string) => i18n[code] ?? code;
  const commit = (next: Row[]) => {
    setRows(next);
    if (next.every((r) => !rowIssue(r))) {
      update((c) => {
        c.entities = entitiesOf(next);
      });
    }
  };
  const patch = (i: number, p: Partial<Row>) => commit(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const free = ENTITY_TYPES.filter((t) => !rows.some((r) => r.type === t));
  const opts = (all: string[], cur: string) => (cur && !all.includes(cur) ? [...all, cur] : all);
  return (
    <section className="card meta-card" aria-labelledby="meta-ent">
      <h2 id="meta-ent" className="card-title">
        Entités
      </h2>
      <p className="muted small">Pour chaque type d'élément suivi, l'espèce qu'apporte cette filière et, si besoin, la maladie dont la validité se calcule avec sa durée.</p>
      {rows.length === 0 && <p className="muted">Aucune entité : cette filière n'en fournit pas.</p>}
      {rows.map((r, i) => {
        const msg = rowIssue(r);
        return (
          <fieldset key={r.type} className="stack" style={{ border: '1px solid var(--line, #d9dee5)', borderRadius: 10, padding: 12, margin: '0 0 10px' }}>
            <legend className="mono" style={{ padding: '0 6px' }}>
              {r.type}
            </legend>
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              <div className="field">
                <label htmlFor={`${id}-sp-${i}`}>Espèce</label>
                <select id={`${id}-sp-${i}`} className="input" value={r.species} disabled={!editable} onChange={(e) => patch(i, { species: e.target.value })}>
                  <option value="">— choisir —</option>
                  {opts(species, r.species).map((s) => (
                    <option key={s} value={s}>
                      {label(s)} ({s})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor={`${id}-di-${i}`}>Maladie de la validité</label>
                <select id={`${id}-di-${i}`} className="input" value={r.disease} disabled={!editable} onChange={(e) => patch(i, { disease: e.target.value, days: e.target.value ? r.days : '' })}>
                  <option value="">aucune</option>
                  {opts(diseases, r.disease).map((s) => (
                    <option key={s} value={s}>
                      {label(s)} ({s})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor={`${id}-dd-${i}`}>Durée de validité (jours)</label>
                <input id={`${id}-dd-${i}`} className="input" type="number" min={1} max={3650} step={1} inputMode="numeric" value={r.days} disabled={!editable || !r.disease} onChange={(e) => patch(i, { days: e.target.value })} />
              </div>
            </div>
            {msg && (
              <p className="tone-warn small" role="status">
                {msg} Cette entité n'est pas encore enregistrée.
              </p>
            )}
            {editable && (
              <button type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => commit(rows.filter((_, j) => j !== i))}>
                Retirer l'entité {r.type}
              </button>
            )}
          </fieldset>
        );
      })}
      {editable && free.length > 0 && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {free.map((t) => (
            <button key={t} type="button" className="btn btn-ghost btn-sm" onClick={() => setRows([...rows, { type: t, species: '', disease: '', days: '' }])}>
              Ajouter l'entité {t}
            </button>
          ))}
        </div>
      )}
      {incomplete && <p className="muted small">Les modifications ne sont enregistrées que lorsque toutes les entités sont complètes.</p>}
      <Issues errors={underPath(errors, 'entities')} warnings={underPath(warnings, 'entities')} />
    </section>
  );
}

function CountryMetadata({ content, editable, update, errors, warnings }: Props) {
  const tz = content.timezone ?? '';
  const known = supportedZones();
  const bad = tz !== '' && !timezoneKnown(tz);
  return (
    <section className="card meta-card" aria-labelledby="meta-tz">
      <h2 id="meta-tz" className="card-title">
        Fuseau horaire
      </h2>
      <p className="muted small">Le fuseau (nom IANA) dans lequel se calculent les dates des exploitations de ce pays.</p>
      <div className="field">
        <label htmlFor="meta-tz-input">Fuseau horaire</label>
        <input
          id="meta-tz-input"
          className="input mono"
          list="meta-tz-list"
          value={tz}
          disabled={!editable}
          aria-invalid={bad}
          onChange={(e) => {
            const v = e.target.value.trim();
            update((c) => {
              if (v) c.timezone = v;
              else delete c.timezone;
            });
          }}
        />
        <datalist id="meta-tz-list">
          {known.map((z) => (
            <option key={z} value={z} />
          ))}
        </datalist>
        {bad && (
          <p className="form-error" role="alert">
            Fuseau inconnu de ce navigateur. Forme attendue : Continent/Ville.
          </p>
        )}
      </div>
      <Issues errors={underPath(errors, 'timezone')} warnings={underPath(warnings, 'timezone')} />
    </section>
  );
}
