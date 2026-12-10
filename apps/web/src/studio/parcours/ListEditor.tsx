/**
 * Editeur de liste generique : tableau, ajout, suppression confirmee, reordonnancement (poignee + fleches), duplication,
 * panneau d'edition a droite (portail) avec sources par valeur. Chaque section n'apporte que ses colonnes et son formulaire.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router';
import type { ParcoursDocument, Sourced } from '../../api/parcours';
import { Dialog, EmptyState } from '../../components/ui';
import { t } from '../../lib/i18n';
import { Heading, RowActions, SourceTags, ToValidate } from './parts';
import { freshCode, labelOf, removeAt, uniqueCode, withLabel } from './model';
import { useEditor } from './useDraft';
import { SourceEditor } from './SourceEditor';
import type { Issue } from '../../api/parcours';

export type Item = Sourced & { code: string; label_key?: string };
type ListKey = 'phases' | 'tasks' | 'health_steps' | 'feeding' | 'biosecurity' | 'kpis' | 'alerts' | 'params' | 'budget_lines';

export interface Column<T> {
  header: string;
  cell: (item: T, doc: ParcoursDocument) => ReactNode;
}

export interface ListEditorProps<T extends Item> {
  id: string;
  listKey: ListKey;
  title: string;
  help?: ReactNode;
  addLabel: string;
  emptyHelp: string;
  columns: Column<T>[];
  nameOf: (item: T, doc: ParcoursDocument) => string;
  /** Element neuf (code unique, libelle) et, si besoin, le document complete (libelles). */
  makeNew: (doc: ParcoursDocument, code: string) => { item: T; doc?: ParcoursDocument };
  newCodeBase: string;
  renderForm: (item: T, patch: (p: Partial<T>) => void, doc: ParcoursDocument) => ReactNode;
  fieldKeys?: string[];
  filter?: (item: T) => boolean;
  filterBar?: ReactNode;
  /** Duplication specifique (ex. une phase avec ses taches) ; sinon copie de l'element. */
  duplicate?: (doc: ParcoursDocument, index: number) => ParcoursDocument;
  /** Libelle de l'element dans la langue du document ; sert aux annonces et a la suppression. */
  labelEditable?: boolean;
  /** Empeche de supprimer le dernier element. */
  minItems?: number;
  extraActions?: (item: T, doc: ParcoursDocument) => ReactNode;
  below?: ReactNode;
  issuePrefix: string;
}

export function ListEditor<T extends Item>(p: ListEditorProps<T>) {
  const { doc, update, readOnly, panelEl, issues } = useEditor();
  const [params, setParams] = useSearchParams();
  const [toDelete, setToDelete] = useState<number | null>(null);
  const [live, setLive] = useState('');
  const focusAfter = useRef<{ code: string; dir: -1 | 1 } | null>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const list = ((doc as unknown as Record<string, T[] | undefined>)[p.listKey] ?? []) as T[];
  const selected = params.get('edit');
  const selIndex = selected ? list.findIndex((x) => x.code === selected) : -1;
  const sel = selIndex >= 0 ? list[selIndex] : undefined;
  const setList = (d: ParcoursDocument, next: T[]) => ({ ...d, [p.listKey]: next }) as ParcoursDocument;
  const open = (code: string | null) => {
    const n = new URLSearchParams(params);
    if (code) n.set('edit', code);
    else n.delete('edit');
    setParams(n, { replace: true });
  };
  const nameAt = (it: T) => p.nameOf(it, doc);
  const rowIssues = (it: T, i: number): Issue[] => issues.filter((x) => x.path.startsWith(`${p.issuePrefix}[${it.code}]`) || x.path.startsWith(`${p.issuePrefix}[${i}]`));

  const add = () => {
    const code = freshCode(list.map((x) => x.code), p.newCodeBase);
    update((d) => {
      const made = p.makeNew(d, code);
      const base = made.doc ?? d;
      const current = ((base as unknown as Record<string, T[] | undefined>)[p.listKey] ?? []).slice();
      return setList(base, [...current, made.item]);
    });
    open(code);
  };
  // Reordonner dans une liste FILTREE : echange avec le voisin VISIBLE, a partir de l'etat courant du document (pas d'une copie de rendu).
  const move = (i: number, dir: -1 | 1) => {
    const code = list[i].code;
    const visible = (l: T[]) => l.map((x, k) => ({ x, k })).filter(({ x }) => !p.filter || p.filter(x));
    let pos = 0;
    let total = 0;
    update((d) => {
      const cur = ((d as unknown as Record<string, T[] | undefined>)[p.listKey] ?? []).slice();
      const vis = visible(cur);
      const at = vis.findIndex(({ x }) => x.code === code);
      const to = at + dir;
      if (at < 0 || to < 0 || to >= vis.length) return d;
      const a = vis[at].k;
      const b = vis[to].k;
      [cur[a], cur[b]] = [cur[b], cur[a]];
      pos = to + 1;
      total = vis.length;
      return setList(d, cur);
    });
    if (pos > 0) {
      focusAfter.current = { code, dir };
      setLive(t('parc.row.moved', { name: nameAt(list[i]), pos: String(pos), total: String(total) }));
    }
  };
  // le focus reste sur la ligne deplacee : si la fleche utilisee devient inactive (bout de liste), il passe a l'autre fleche
  useEffect(() => {
    const f = focusAfter.current;
    if (!f) return;
    focusAfter.current = null;
    const row = tableRef.current?.querySelector<HTMLElement>(`tr[data-code="${CSS.escape(f.code)}"]`);
    const same = row?.querySelector<HTMLButtonElement>(`button[data-move="${f.dir}"]`);
    const other = row?.querySelector<HTMLButtonElement>(`button[data-move="${-f.dir}"]`);
    (same && !same.disabled ? same : other)?.focus();
  });
  const dup = (i: number) => {
    update((d) => {
      if (p.duplicate) return p.duplicate(d, i);
      const src = list[i];
      const code = uniqueCode(list.map((x) => x.code), src.code);
      const copy = { ...structuredClone(src), code } as T;
      let out = setList(d, [...list.slice(0, i + 1), copy, ...list.slice(i + 1)]);
      if (src.label_key) {
        const key = `${src.label_key}_${code.slice(src.code.replace(/_\d+$/, '').length + 1)}`;
        copy.label_key = key;
        for (const lang of Object.keys(d.i18n ?? {})) if (d.i18n?.[lang]?.[src.label_key] !== undefined) out = withLabel(out, lang, key, d.i18n![lang][src.label_key]);
      }
      return out;
    });
  };
  const del = (i: number) => {
    const name = nameAt(list[i]);
    update((d) => setList(d, removeAt(list, i)));
    if (list[i].code === selected) open(null);
    setToDelete(null);
    setLive(t('parc.row.deleted', { name }));
  };
  const patch = (i: number, part: Partial<T>) => update((d) => setList(d, list.map((x, k) => (k === i ? ({ ...x, ...part } as T) : x))));

  const shown = list.map((it, i) => ({ it, i })).filter(({ it }) => !p.filter || p.filter(it));
  const toValidate = list.filter((x) => x.a_valider).length;

  return (
    <section className="pc-section" aria-labelledby={p.id}>
      <Heading
        id={p.id}
        title={p.title}
        count={list.length}
        toValidate={toValidate}
        help={p.help}
        actions={
          <button type="button" className="btn btn-primary btn-sm" disabled={readOnly} onClick={add}>
            + {p.addLabel}
          </button>
        }
      />
      {p.filterBar}
      <p className="pc-hint">{t('parc.row.reorderHelp')}</p>
      <div className="sr-only" role="status" aria-live="polite">
        {live}
      </div>
      {list.length === 0 ? (
        <EmptyState title={p.title} action={!readOnly ? <button type="button" className="btn btn-primary btn-sm" onClick={add}>+ {p.addLabel}</button> : undefined}>
          {t('parc.list.empty.section', { help: p.emptyHelp })}
        </EmptyState>
      ) : (
        <div className="pc-table-wrap">
          <table className="pc-table" ref={tableRef}>
            <caption className="sr-only">{p.title}</caption>
            <thead>
              <tr>
                {p.columns.map((c) => (
                  <th key={c.header} scope="col">
                    {c.header}
                  </th>
                ))}
                <th scope="col">{t('parc.task.col.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map(({ it, i }, vi) => {
                const bad = rowIssues(it, i);
                const name = nameAt(it);
                return (
                  <tr key={it.code} data-code={it.code} className={`${it.code === selected ? 'pc-sel' : ''}${bad.length ? ' pc-row-bad' : ''}`} aria-current={it.code === selected ? 'true' : undefined}>
                    {p.columns.map((c, ci) => (
                      <td key={c.header}>
                        {ci === 0 ? (
                          <>
                            <button type="button" className="pc-link" aria-label={t('parc.row.edit', { name })} onClick={() => open(it.code)}>
                              {name}
                            </button>
                            <span className="pc-code">{it.code}</span>
                            {it.a_valider && <ToValidate ai={it.provenance?.origin === 'ia'} />}
                            {bad.length > 0 && (
                              <span className="pc-err" role="alert">
                                {bad.map((b) => b.code).join(', ')}
                              </span>
                            )}
                            {c.cell(it, doc)}
                          </>
                        ) : (
                          c.cell(it, doc)
                        )}
                      </td>
                    ))}
                    <td>
                      <RowActions name={name} index={vi} total={shown.length} readOnly={readOnly} onMove={(d) => move(i, d)} onDuplicate={() => dup(i)} onDelete={() => (list.length <= (p.minItems ?? 0) ? setLive(t('parc.phase.lastOne')) : setToDelete(i))} />
                      {p.extraActions?.(it, doc)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {p.below}
      {panelEl &&
        createPortal(
          sel ? (
            <div className="pc-panel" role="region" aria-label={t('parc.panel.edit', { name: nameAt(sel) })}>
              <div className="pc-panel-head">
                <h3>{t('parc.panel.edit', { name: nameAt(sel) })}</h3>
                <button type="button" className="pc-ib" aria-label={t('parc.panel.close')} onClick={() => open(null)}>
                  ×
                </button>
              </div>
              {sel.a_valider && (
                <p className="pc-tv-note">
                  <ToValidate ai={sel.provenance?.origin === 'ia'} /> {t('parc.ed.sourcesNote')}
                </p>
              )}
              <div className="pc-form">
                <div className="pc-field">
                  <span className="pc-lbl">{t('parc.field.code')}</span>
                  <code className="pc-code-box">{sel.code}</code>
                </div>
                {p.labelEditable !== false && sel.label_key && (
                  <>
                    <LabelField lang="fr" label={t('parc.field.labelFr')} doc={doc} k={sel.label_key} disabled={readOnly} update={update} />
                    <LabelField lang="en" label={t('parc.field.labelEn')} doc={doc} k={sel.label_key} disabled={readOnly} update={update} />
                  </>
                )}
                {p.renderForm(sel, (part) => patch(selIndex, part), doc)}
              </div>
              <SourceEditor item={sel} fieldKeys={p.fieldKeys ?? []} doc={doc} disabled={readOnly} onChange={(part) => patch(selIndex, part as Partial<T>)} />
              <div className="pc-structs">
                <h4>{t('parc.panel.structures')}</h4>
                <p className="pc-muted">{t('parc.org.locks.help')}</p>
              </div>
            </div>
          ) : (
            <p className="pc-muted">{t('parc.panel.none')}</p>
          ),
          panelEl,
        )}
      {toDelete !== null && list[toDelete] && (
        <Dialog
          open
          onClose={() => setToDelete(null)}
          title={t('parc.row.confirmDelete', { name: nameAt(list[toDelete]) })}
          size="sm"
          footer={
            <>
              <button type="button" className="btn btn-ghost" onClick={() => setToDelete(null)}>
                {t('parc.new.cancel')}
              </button>
              <button type="button" className="btn btn-danger" onClick={() => del(toDelete)}>
                {t('parc.row.del', { name: '' }).trim()}
              </button>
            </>
          }
        >
          <p>{t('parc.row.confirmDelete', { name: nameAt(list[toDelete]) })}</p>
        </Dialog>
      )}
    </section>
  );
}

function LabelField({ lang, label, doc, k, disabled, update }: { lang: string; label: string; doc: ParcoursDocument; k: string; disabled: boolean; update: (fn: (d: ParcoursDocument) => ParcoursDocument) => void }) {
  const id = `lbl-${lang}-${k}`;
  return (
    <div className="pc-field">
      <label htmlFor={id}>{label}</label>
      <input id={id} type="text" maxLength={2000} disabled={disabled} value={doc.i18n?.[lang]?.[k] ?? (lang === 'fr' ? labelOf(doc, k) : '')} onChange={(e) => update((d) => withLabel(d, lang, k, e.target.value))} />
    </div>
  );
}

/** Mise en page de la colonne « sources » commune a toutes les listes. */
export const sourcesColumn = <T extends Item>(doc: ParcoursDocument): Column<T> => ({
  header: t('parc.phase.col.sources'),
  cell: (it) => <SourceTags ids={it.sources} sources={doc.sources} />,
});
