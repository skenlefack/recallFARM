import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ApiError } from '../../api/client';
import { aggApi, routingApi, type AggregatorSummary, type CountryMethods, type Route, type RoutingSettings, type RoutingView, type RoutingWarning } from '../../api/aggregators';
import { Card, EmptyState, ErrorState, Pill, SkeletonRows, useToast } from '../../components/ui';
import { dateTime } from '../../lib/format';
import { t } from '../../lib/i18n';
import { useAuth } from '../auth';
import { usePageMeta } from '../hooks';
import { ReasonDialog, Row, aggregatorRights, countryName, coverageLabel, methodLabel, tOr } from '../aggregators/common';

export { coverageLabel };

import RoutingJournalCard from '../aggregators/RoutingJournalCard';
import { AGGREGATORS_KEY, ROUTING_KEY } from '../aggregators/packs';


/** Ordre des champs d'une ligne, pour trouver le premier en erreur. */
const FIELD_ORDER = ['country', 'method', 'aggregator', 'priority', 'weight'] as const;

/** Ligne en cours d'edition : `key` est local (jamais envoye). */
export interface DraftRoute {
  key: number;
  country: string;
  method: string;
  aggregator: string;
  priority: number;
  weight: number;
  enabled: boolean;
}

let nextKey = 1;
export const toDraft = (r: Route): DraftRoute => ({
  key: nextKey++,
  country: r.country ?? '',
  method: r.method,
  aggregator: r.aggregator,
  priority: r.priority,
  weight: r.weight ?? 100,
  enabled: r.enabled ?? true,
});
export const fromDraft = (d: DraftRoute): Route => ({
  country: d.country.trim() === '' ? null : d.country.trim(),
  method: d.method.trim(),
  aggregator: d.aggregator,
  priority: d.priority,
  weight: d.weight,
  enabled: d.enabled,
});

/** Cle « pays:moyen » d'une route (« * » = tout pays), comme `routed_for` et `accept_uncovered`. */
export const coverageKey = (r: { country?: string | null; method: string }) => `${r.country ? r.country : '*'}:${r.method}`;

/** Moyens proposes pour un pays (« » = tout pays : ceux de n'importe quel pack, sans doublon). */
export function methodsFor(countries: CountryMethods[], country: string): { code: string; label: string }[] {
  if (country) return countries.find((c) => c.country === country)?.methods ?? [];
  const seen = new Map<string, { code: string; label: string }>();
  for (const m of countries.flatMap((c) => c.methods)) if (!seen.has(m.code)) seen.set(m.code, m);
  return [...seen.values()];
}

/** Routes par priorite croissante : 1 = la plus haute, passe en premier (tri stable, l'ordre du serveur departage). */
export const sortRoutes = (rs: Route[]): Route[] => [...rs].sort((a, b) => a.priority - b.priority);

/** Texte traduit d'un avertissement du routage ; `message` du serveur en repli pour un code que ce client ne connait pas. */
export function warningText(w: RoutingWarning, countries: CountryMethods[], aggs: AggregatorSummary[]): string {
  return tOr(`route.warning.${w.code}`, w.message, {
    country: w.country ? countryName(w.country) : t('route.country.all'),
    method: w.method ? methodLabel(countries, w.method, w.country) : '—',
    aggregator: w.aggregator ? (aggs.find((a) => a.code === w.aggregator)?.label ?? w.aggregator) : '—',
  });
}

/** Numeros (a partir de 1) des lignes en double dans le brouillon : meme pays, meme moyen, meme agregateur (refuse par le serveur). */
export function duplicateRoutes(rows: DraftRoute[]): number[] {
  const seen = new Set<string>();
  const out: number[] = [];
  rows.forEach((r, i) => {
    const k = `${r.country.trim()}|${r.method.trim()}|${r.aggregator}`;
    if (seen.has(k)) out.push(i + 1);
    else seen.add(k);
  });
  return out;
}

/**
 * Couvertures perdues, meme calcul que le serveur (PUT /admin/payment-routing, fragment 0.6.0) : seulement quand la base n'a
 * aucune route active. Pour chaque pays C de `countries` et chaque route du fichier NON masquee dont le moyen est dans le pack
 * de C, la cle « C:moyen » est perdue si le brouillon n'a aucune route active de ce moyen pour C ou pour tout pays.
 * Cles toujours « PAYS:moyen », jamais « * » : la liste part telle quelle dans `accept_uncovered`.
 */
export function lostCoverage(view: Pick<RoutingView, 'routes' | 'file_routing' | 'countries'>, draft: Route[]): string[] {
  if ((view.routes ?? []).some((r) => r.enabled !== false)) return [];
  const live = draft.filter((r) => r.enabled !== false);
  const lost = new Set<string>();
  for (const c of view.countries ?? []) {
    const offered = new Set(c.methods.map((m) => m.code));
    for (const f of view.file_routing ?? []) {
      if (f.shadowed || (f.country != null && f.country !== c.country) || !offered.has(f.method)) continue;
      if (!live.some((r) => r.method === f.method && (r.country == null || r.country === c.country))) lost.add(`${c.country}:${f.method}`);
    }
  }
  return [...lost].sort();
}

/** Erreurs de saisie d'une ligne (cles i18n), dans les memes bornes que le fragment. */
export function routeProblems(d: DraftRoute): string[] {
  const out: string[] = [];
  if (d.country.trim() !== '' && !/^[A-Z]{2}$/.test(d.country.trim())) out.push('route.error.country');
  if (!/^[a-z0-9_]{2,30}$/.test(d.method.trim())) out.push('route.error.method');
  if (!d.aggregator) out.push('route.error.aggregator');
  if (!Number.isInteger(d.priority) || d.priority < 1 || d.priority > 9) out.push('route.error.priority');
  if (!Number.isInteger(d.weight) || d.weight < 0 || d.weight > 100) out.push('route.error.weight');
  return out;
}

/** Empreinte de la table du serveur telle que le brouillon la montre (triee par priorite, valeurs par defaut posees). */
const sigOf = (rs: Route[]) => JSON.stringify(sortRoutes(rs).map((r) => fromDraft(toDraft(r))));
const SETTING_KEYS: (keyof RoutingSettings)[] = ['breaker_window_s', 'breaker_min_calls', 'breaker_failure_ratio_pct', 'breaker_open_s', 'initiate_budget_s'];

function HaltCard({ view, canWrite, onAsk }: { view: RoutingView; canWrite: boolean; onAsk: () => void }) {
  const halted = view.halted;
  return (
    <Card id="routing-halt" title={t('route.halt.title')} padded>
      {halted ? (
        <div className="error-state compact" role="status">
          <span className="error-icon" aria-hidden="true">
            !
          </span>
          <div>
            <h3>{t('route.halt.active')}</h3>
            <p>{t('route.halt.active.detail', { date: halted.at ? dateTime(halted.at) : '—', reason: halted.reason ?? '—' })}</p>
          </div>
        </div>
      ) : (
        <p>
          <Pill tone="ok">{t('route.halt.inactive')}</Pill>
        </p>
      )}
      <p className="muted small">{t('route.halt.help')}</p>
      {canWrite && (
        <div>
          <button type="button" className={halted ? 'btn btn-primary btn-sm' : 'btn btn-danger btn-sm'} onClick={onAsk}>
            {t(halted ? 'route.resume.button' : 'route.halt.button')}
          </button>
        </div>
      )}
    </Card>
  );
}

export default function PaymentRouting() {
  usePageMeta(t('route.title'), t('route.subtitle'));
  const { me, isLoading } = useAuth();
  const rights = aggregatorRights(me);
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ROUTING_KEY, queryFn: routingApi.get, enabled: rights.read });
  const aggs = useQuery({ queryKey: AGGREGATORS_KEY, queryFn: aggApi.list, select: (x) => x.data ?? [], enabled: rights.read });
  const [rows, setRows] = useState<DraftRoute[]>([]);
  const [baseGen, setBaseGen] = useState<number | null>(null);
  const [kept, setKept] = useState(false);
  /** Messages d'erreur de saisie : chacun a son identifiant, repris par aria-describedby du champ concerne. */
  const [errors, setErrors] = useState<{ id: string; key: number; msgKey: string }[]>([]);
  /** Champs en erreur apres un essai d'enregistrement : « <cle de ligne>:<champ> ». */
  const [invalid, setInvalid] = useState<Map<string, string[]>>(new Map());
  const [saving, setSaving] = useState(false);
  const [accept, setAccept] = useState(false);
  const [serverLost, setServerLost] = useState<string[]>([]);
  const [halting, setHalting] = useState(false);
  const view = q.data;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const baseGenRef = useRef<number | null>(null);
  baseGenRef.current = baseGen;
  const savedSig = useRef<string | null>(null);

  /** Le brouillon repart de la table du serveur (generation comprise). */
  const loadDraft = (v: RoutingView) => {
    setRows(sortRoutes(v.routes).map(toDraft));
    setBaseGen(v.generation);
    setErrors([]);
    setServerLost([]);
    setKept(false);
    savedSig.current = sigOf(v.routes);
  };

  // la table du serveur change (arret global, reprise, actualiser, autre administrateur) : un brouillon intact est remplace,
  // un brouillon modifie est GARDE avec sa generation de base : l'enregistrer reste refuse si la table a change (PAY-ROUTE-STALE)
  useEffect(() => {
    if (!view) return;
    const clean = savedSig.current === null || JSON.stringify(rowsRef.current.map(fromDraft)) === savedSig.current;
    if (clean) {
      loadDraft(view);
      return;
    }
    if (sigOf(view.routes) === savedSig.current) setBaseGen(view.generation); // seule la generation a change : la base du brouillon est toujours bonne
    else if (view.generation !== baseGenRef.current) setKept(true);
    // loadDraft n'utilise que des setters stables
  }, [view]);

  const draftRoutes = useMemo(() => rows.map(fromDraft), [rows]);
  const dirty = !!view && JSON.stringify(draftRoutes) !== sigOf(view.routes);
  // meme calcul que le serveur (seulement quand la base n'a aucune route active, cles « PAYS:moyen ») ; apres un 422, la liste
  // du serveur (details.uncovered) fait foi
  const localLost = view ? lostCoverage(view, draftRoutes) : [];
  const lost = serverLost.length > 0 ? [...serverLost].sort() : localLost;
  const lostSig = lost.join('|');
  // une confirmation ne vaut que pour la liste qui etait affichee
  useEffect(() => setAccept(false), [lostSig]);
  // apres toute modification des lignes (edition, suppression) : les marques « doublon » qui ne valent plus et les erreurs d'une ligne retiree disparaissent
  useEffect(() => {
    if (invalid.size === 0 && errors.length === 0) return;
    const keys = new Set(rows.map((r) => r.key));
    const dupKeys = new Set(duplicateRoutes(rows).map((n) => rows[n - 1].key));
    const gone = new Set<string>();
    for (const [k, ids] of invalid) {
      const rk = Number(k.split(':')[0]);
      for (const id of ids) if (!keys.has(rk) || (id.endsWith('-dup') && !dupKeys.has(rk))) gone.add(id);
    }
    for (const e of errors) {
      const m = /^routing-err-(\d+)-/.exec(e.id);
      if (m && !keys.has(Number(m[1]))) gone.add(e.id);
    }
    if (gone.size === 0) return;
    setInvalid((prev) => {
      const next = new Map<string, string[]>();
      for (const [k, ids] of prev) {
        const left = ids.filter((id) => !gone.has(id));
        if (left.length > 0) next.set(k, left);
      }
      return next;
    });
    setErrors((prev) => prev.filter((e) => !gone.has(e.id)));
  }, [rows, invalid, errors]);
  const countries = view?.countries ?? [];

  const save = useMutation({
    mutationFn: (reason: string) =>
      routingApi.put({ expected_generation: baseGen ?? view!.generation, routes: draftRoutes, reason, ...(accept && lost.length ? { accept_uncovered: lost } : {}) }),
    onSuccess: (v) => {
      toast(t('route.save.done'));
      loadDraft(v);
      qc.setQueryData(ROUTING_KEY, v);
      qc.invalidateQueries({ queryKey: AGGREGATORS_KEY });
      qc.invalidateQueries({ queryKey: [...ROUTING_KEY, 'journal'] });
      setSaving(false);
      setAccept(false);
    },
    onError: async (e) => {
      if (e instanceof ApiError && e.rule === 'PAY-ROUTE-STALE') {
        // la table a change depuis le debut du brouillon : on la recharge et le brouillon repart du serveur
        setSaving(false);
        toast(t('agg.rule.PAY-ROUTE-STALE'), 'err');
        try {
          const fresh = await routingApi.get();
          loadDraft(fresh);
          qc.setQueryData(ROUTING_KEY, fresh);
        } catch {
          qc.invalidateQueries({ queryKey: ROUTING_KEY }); // rechargement impossible : l'ecran montrera l'erreur
        }
      } else if (e instanceof ApiError && e.rule === 'PAY-ROUTE-COVERAGE') {
        const u = e.details?.uncovered;
        setAccept(false); // la liste du serveur est a reconfirmer en entier
        if (Array.isArray(u)) setServerLost(u.filter((x): x is string => typeof x === 'string'));
      }
    },
  });
  const halt = useMutation({
    mutationFn: (reason: string) => (view?.halted ? routingApi.resume(reason) : routingApi.halt(reason)),
    onSuccess: (v) => {
      toast(t(view?.halted ? 'route.resume.done' : 'route.halt.done'));
      qc.setQueryData(ROUTING_KEY, v);
      qc.invalidateQueries({ queryKey: [...ROUTING_KEY, 'journal'] });
      setHalting(false);
    },
  });

  if (isLoading || !me) return <SkeletonRows rows={4} cols={4} />;
  if (!rights.read) return <EmptyState title={t('route.denied.title')}>{t('route.denied.body')}</EmptyState>;

  // toute modification du brouillon efface la liste du serveur (obsolete) : le calcul local reprend la main
  const changeRows = (f: (rs: DraftRoute[]) => DraftRoute[]) => {
    setServerLost([]);
    setRows(f);
  };
  const edit = (key: number, patch: Partial<DraftRoute>) => {
    // un champ corrige n'est plus en erreur ; changer le pays, le moyen ou l'agregateur efface aussi la marque « doublon » de la ligne
    const touched = new Set(Object.keys(patch).map((f) => `${key}:${f}`));
    const dupKey = `${key}:aggregator`;
    const dupGone = ['country', 'method', 'aggregator'].some((f) => f in patch); // la marque « doublon » (portee par le champ agregateur) ne vaut plus
    const gone = new Set<string>();
    for (const k of touched) for (const id of invalid.get(k) ?? []) gone.add(id);
    if (dupGone) for (const id of invalid.get(dupKey) ?? []) if (id.endsWith('-dup')) gone.add(id);
    if (gone.size > 0) {
      setInvalid((prev) => {
        const next = new Map(prev);
        for (const k of touched) next.delete(k);
        const left = (next.get(dupKey) ?? []).filter((id) => !gone.has(id));
        if (left.length > 0) next.set(dupKey, left);
        else next.delete(dupKey);
        return next;
      });
      setErrors((prev) => prev.filter((e) => !gone.has(e.id)));
    }
    changeRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };
  const ask = () => {
    // chaque probleme a son identifiant ; le champ concerne le reference par aria-describedby (pas une liste globale)
    // le numero « Route N » est calcule a l'affichage (la ligne peut changer de rang quand une autre est retiree)
    const items: { id: string; msgKey: string; field: string; key: number }[] = [];
    rows.forEach((r) => routeProblems(r).forEach((k) => {
      const field = k.replace('route.error.', '');
      items.push({ id: `routing-err-${r.key}-${field}`, msgKey: k, field, key: r.key });
    }));
    duplicateRoutes(rows).forEach((n) => items.push({ id: `routing-err-${rows[n - 1].key}-dup`, msgKey: 'route.error.duplicate', field: 'aggregator', key: rows[n - 1].key }));
    setErrors(items.map(({ id, key, msgKey }) => ({ id, key, msgKey })));
    const bad = new Map<string, string[]>();
    for (const it of items) bad.set(`${it.key}:${it.field}`, [...(bad.get(`${it.key}:${it.field}`) ?? []), it.id]);
    setInvalid(bad);
    if (items.length === 0) setSaving(true);
    else {
      // le focus va au premier champ en erreur
      const first = rows.flatMap((r) => FIELD_ORDER.map((f) => `${r.key}:${f}`)).find((k) => bad.has(k));
      if (first) document.getElementById(`route-${first.replace(':', '-')}`)?.focus();
    }
  };
  /** Attributs d'un champ de route : identifiant (pour le focus), erreur et description propre au champ. */
  const fieldProps = (key: number, field: string) => {
    const ids = invalid.get(`${key}:${field}`);
    return { id: `route-${key}-${field}`, 'aria-invalid': ids ? true : undefined, 'aria-describedby': ids?.join(' ') } as const;
  };
  const add = () => changeRows((rs) => [...rs, { key: nextKey++, country: '', method: '', aggregator: '', priority: 5, weight: 100, enabled: true }]);
  const w = rights.write;

  return (
    <>
      <div className="toolbar">
        <Link to="/admin/agregateurs" className="btn btn-ghost btn-sm">
          {t('route.back')}
        </Link>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => q.refetch()} disabled={q.isFetching}>
          {t('agg.refresh')}
        </button>
      </div>
      {q.isLoading || aggs.isLoading ? (
        <SkeletonRows rows={5} cols={6} />
      ) : q.isError || !view ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <>
          <HaltCard view={view} canWrite={w} onAsk={() => setHalting(true)} />
          {(view.warnings ?? []).length > 0 && (
            <div className="error-state compact" role="status" id="routing-warnings">
              <span className="error-icon" aria-hidden="true">
                !
              </span>
              <div>
                <h3>{t('route.warnings.title')}</h3>
                <p>{t('route.warnings.body')}</p>
                <ul className="small">
                  {(view.warnings ?? []).map((x) => (
                    <li key={`${x.code}|${x.country}|${x.method}|${x.aggregator}`} data-code={x.code}>
                      {warningText(x, countries, aggs.data ?? [])}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
          {view.source === 'fichier' && (view.file_routing ?? []).length > 0 && (
            <Card id="routing-file" title={t('route.file.title')} padded>
              <p className="muted small">{t('route.file.help')}</p>
              <div className="table-wrap">
                <table className="table table-stack">
                  <caption className="sr-only">{t('route.file.caption')}</caption>
                  <thead>
                    <tr>
                      <th scope="col">{t('route.file.col.country')}</th>
                      <th scope="col">{t('route.file.col.method')}</th>
                      <th scope="col">{t('route.file.col.connector')}</th>
                      <th scope="col">{t('route.file.col.state')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {view.file_routing.map((f) => (
                      <tr key={`${f.country}|${f.method}|${f.connector}`} data-shadowed={f.shadowed}>
                        <td>{f.country ? countryName(f.country) : t('route.country.all')}</td>
                        <td>{methodLabel(countries, f.method, f.country)}</td>
                        <td className="mono">{f.connector}</td>
                        <td>
                          {f.shadowed ? (
                            <>
                              <Pill tone="warn">{t('route.file.shadowed')}</Pill>
                              <span className="cell-sub">{t('route.file.shadowed.help')}</span>
                            </>
                          ) : (
                            <Pill tone="ok">{t('route.file.active')}</Pill>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
          <Card id="routing-table" title={t('route.table.title')} padded>
            <p className="muted small">{tOr(`route.source.${view.source}`, t('route.source.unknown'))}</p>
            <p className="muted small">{t('route.table.help')}</p>
            <div className="note" role="note">
              <strong>{t('route.nofallback.title')}</strong> {t('route.nofallback.body')}
            </div>
            {!w && <p className="muted small">{t('route.readonly')}</p>}
            {kept && (
              <p className="muted small" role="status" id="routing-kept">
                {t('route.kept')}
              </p>
            )}
            {rows.length === 0 ? (
              <EmptyState title={t('route.empty.title')}>{t(view.source === 'fichier' ? 'route.empty.file' : 'route.empty.body')}</EmptyState>
            ) : (
              <div className="table-wrap">
                <table className="table table-stack">
                  <caption className="sr-only">{t('route.table.caption')}</caption>
                  <thead>
                    <tr>
                      <th scope="col">{t('route.col.country')}</th>
                      <th scope="col">{t('route.col.method')}</th>
                      <th scope="col">{t('route.col.aggregator')}</th>
                      <th scope="col">{t('route.col.priority')}</th>
                      <th scope="col">{t('route.col.weight')}</th>
                      <th scope="col">{t('route.col.enabled')}</th>
                      <th scope="col">
                        <span className="sr-only">{t('route.col.actions')}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => {
                      const n = String(i + 1);
                      return (
                        <tr key={r.key}>
                          <td data-label={t('route.col.country')}>
                            <select
                              className="input input-sm"
                              {...fieldProps(r.key, 'country')}
                              value={r.country}
                              disabled={!w}
                              aria-label={t('route.country.label', { n })}
                              onChange={(e) => {
                                const country = e.target.value;
                                // un moyen que le pack du nouveau pays ne propose pas est retire : il faut en choisir un autre
                                const keep = methodsFor(countries, country).some((m) => m.code === r.method);
                                edit(r.key, { country, method: keep ? r.method : '' });
                              }}
                            >
                              <option value="">{t('route.country.all')}</option>
                              {!countries.some((c) => c.country === r.country) && r.country !== '' && <option value={r.country}>{countryName(r.country)}</option>}
                              {countries.map((c) => (
                                <option key={c.country} value={c.country}>
                                  {countryName(c.country)}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td data-label={t('route.col.method')}>
                            <select className="input input-sm" {...fieldProps(r.key, 'method')} value={r.method} disabled={!w} aria-label={t('route.method.label', { n })} onChange={(e) => edit(r.key, { method: e.target.value })}>
                              <option value="">{t('route.method.pick')}</option>
                              {r.method !== '' && !methodsFor(countries, r.country).some((m) => m.code === r.method) && <option value={r.method}>{methodLabel(countries, r.method, r.country)}</option>}
                              {methodsFor(countries, r.country).map((m) => (
                                <option key={m.code} value={m.code}>
                                  {m.label}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td data-label={t('route.col.aggregator')}>
                            <select className="input input-sm" {...fieldProps(r.key, 'aggregator')} value={r.aggregator} disabled={!w} aria-label={t('route.aggregator.label', { n })} onChange={(e) => edit(r.key, { aggregator: e.target.value })}>
                              <option value="">{t('route.aggregator.pick')}</option>
                              {(aggs.data ?? []).map((a) => (
                                <option key={a.code} value={a.code}>
                                  {a.label}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td data-label={t('route.col.priority')}>
                            <select className="input input-sm" style={{ width: 120 }} {...fieldProps(r.key, 'priority')} value={String(r.priority)} disabled={!w} aria-label={t('route.priority.label', { n })} onChange={(e) => edit(r.key, { priority: Number(e.target.value) })}>
                              {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((p) => (
                                <option key={p} value={p}>
                                  {p === 1 ? t('route.priority.first', { n: '1' }) : p === 9 ? t('route.priority.last', { n: '9' }) : p}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td data-label={t('route.col.weight')}>
                            <input className="input input-sm" style={{ width: 80 }} {...fieldProps(r.key, 'weight')} type="number" min={0} max={100} step={1} value={Number.isNaN(r.weight) ? '' : r.weight} disabled={!w} aria-label={t('route.weight.label', { n })} onChange={(e) => edit(r.key, { weight: e.target.value === '' ? NaN : Number(e.target.value) })} />
                          </td>
                          <td data-label={t('route.col.enabled')}>
                            <input type="checkbox" checked={r.enabled} disabled={!w} aria-label={t('route.enabled.label', { n })} onChange={(e) => edit(r.key, { enabled: e.target.checked })} />
                          </td>
                          <td className="right">
                            {w && (
                              <button type="button" className="btn btn-ghost btn-sm" aria-label={t('route.remove.label', { n })} onClick={() => changeRows((rs) => rs.filter((x) => x.key !== r.key))}>
                                {t('route.remove')}
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {lost.length > 0 && (
              <div className="error-state compact" role="status" id="routing-lost">
                <span className="error-icon" aria-hidden="true">
                  !
                </span>
                <div>
                  <h3>{t('route.lost.title')}</h3>
                  <p>{t('route.lost.body')}</p>
                  <ul className="small">
                    {lost.map((k) => (
                      <li key={k} title={k}>
                        {coverageLabel(k, countries)}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
            {errors.length > 0 && (
              <div className="form-error" role="alert">
                <p>{t('route.error.title')}</p>
                <ul>
                  {errors.map((e) => (
                    <li key={e.id} id={e.id}>
                      {t('route.error.line', { n: String(rows.findIndex((r) => r.key === e.key) + 1), msg: t(e.msgKey) })}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="muted small">{t('route.audit')}</p>
            {w && (
              <div className="toolbar">
                <button type="button" className="btn btn-ghost btn-sm" onClick={add}>
                  {t('route.add')}
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => loadDraft(view)} disabled={!dirty}>
                  {t('route.reset')}
                </button>
                <button type="button" className="btn btn-primary btn-sm" onClick={ask} disabled={!dirty}>
                  {t('route.save')}
                </button>
              </div>
            )}
          </Card>
          <Card id="routing-settings" title={t('route.settings.title')} padded>
            <p className="muted small">{t('route.settings.help')}</p>
            <dl className="dl">
              {SETTING_KEYS.map((k) => (
                <Row key={k} label={t(`route.settings.${k}`)}>
                  {view.settings[k] ?? '—'}
                </Row>
              ))}
            </dl>
          </Card>
          <RoutingJournalCard countries={countries} />
        </>
      )}
      <ReasonDialog
        open={saving}
        title={t('route.save.title')}
        body={t('route.save.body')}
        confirmLabel={t('route.save.confirm')}
        label={t('agg.reason')}
        help={t('agg.reason.help')}
        tooShort={t('agg.reason.short')}
        pending={save.isPending}
        error={save.error}
        confirmDisabled={lost.length > 0 && !accept}
        onConfirm={(r) => save.mutate(r)}
        onClose={() => (save.reset(), setSaving(false))}
      >
        {lost.length > 0 && (
          <div className="field">
            <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} /> {t('route.lost.confirm')}
            </label>
            <ul>
              {lost.map((k) => (
                <li key={k} title={k}>
                  {coverageLabel(k, countries)}
                </li>
              ))}
            </ul>
          </div>
        )}
      </ReasonDialog>
      <ReasonDialog
        open={halting}
        title={t(view?.halted ? 'route.resume.dialog.title' : 'route.halt.dialog.title')}
        body={t(view?.halted ? 'route.resume.dialog.body' : 'route.halt.dialog.body')}
        confirmLabel={t(view?.halted ? 'route.resume.confirm' : 'route.halt.confirm')}
        label={t('agg.reason')}
        help={t('agg.reason.help')}
        tooShort={t('agg.reason.short')}
        danger={!view?.halted}
        pending={halt.isPending}
        error={halt.error}
        onConfirm={(r) => halt.mutate(r)}
        onClose={() => (halt.reset(), setHalting(false))}
      />
    </>
  );
}
