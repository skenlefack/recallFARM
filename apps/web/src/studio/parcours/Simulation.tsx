/** C08 · Simulation sur un lot fictif : moteurs du serveur, rien n'est enregistre. */
import { useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import { parcoursApi, type OccurrenceStatus, type SimulationView, type TaskOccurrence } from '../../api/parcours';
import { num, pct } from '../../lib/format';
import { t } from '../../lib/i18n';
import { SkeletonRows } from '../../components/ui';
import { budgetCurrencies, fmtMoney, labelOf } from './model';
import { NumField, SelectField, TextField } from './parts';
import { useEditor } from './useDraft';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Jour calendaire LOCAL (et non UTC) : le « aujourd'hui » de l'utilisateur ne change pas a 23 h en Afrique de l'Ouest et du Centre. */
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function stats(occ: readonly TaskOccurrence[]) {
  const done = occ.filter((o) => o.status === 'realisee_dans_les_delais' || o.status === 'realisee_hors_delais');
  const onTime = done.length === 0 ? null : done.filter((o) => o.status === 'realisee_dans_les_delais').length / done.length;
  const late = done.filter((o) => (o.ecart_jours ?? 0) > 0);
  return {
    total: occ.length,
    onTime,
    lateAvg: late.length ? late.reduce((a, o) => a + (o.ecart_jours ?? 0), 0) / late.length : 0,
    missedCritical: occ.filter((o) => o.critical && o.status === 'non_realisee').length,
  };
}

/** Cellule CSV : une valeur qui commencerait par un caractere de formule (= + - @ tab retour) est neutralisee par une apostrophe. */
const csvCell = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""');
export function toCsv(rows: readonly TaskOccurrence[], label: (o: TaskOccurrence) => string): string {
  const head = [t('parc.csv.due'), t('parc.csv.occurrence'), t('parc.csv.key'), t('parc.csv.phase'), t('parc.csv.windowStart'), t('parc.csv.windowEnd'), t('parc.csv.status'), t('parc.csv.critical')];
  const body = rows.map((o) => [o.due_date, label(o), o.key, o.phase ?? '', o.window_start, o.window_end, t(`parc.occ.${o.status}`), o.critical ? t('parc.csv.yes') : t('parc.csv.no')].map((c) => `"${csvCell(String(c))}"`).join(','));
  return [head.map((h) => `"${csvCell(h)}"`).join(','), ...body].join('\n');
}

export default function Simulation() {
  const { doc, version } = useEditor();
  const currencies = budgetCurrencies(doc);
  const today = isoDay(new Date());
  const [start, setStart] = useState(isoDay(new Date(Date.now() - 10 * 86_400_000)));
  const [now, setNow] = useState(today);
  const [count, setCount] = useState<number | undefined>(1000);
  const [cur, setCur] = useState(currencies[0] ?? '');
  const [error, setError] = useState('');
  const m = useMutation({
    mutationFn: () => parcoursApi.simulate(version.id, { start_date: start, today: now, count: count ?? 0, currency: cur }),
    onError: (e) => setError(e instanceof ApiError ? e.message : t('parc.sim.failed')),
    onSuccess: () => setError(''),
  });
  const valid = DATE.test(start) && DATE.test(now) && !!count && count >= 1 && !!cur;
  const sim: SimulationView | undefined = m.data;
  const label = (o: TaskOccurrence) => labelOf(doc, (doc.tasks ?? []).find((x) => x.code === o.code)?.label_key ?? (doc.health_steps ?? []).find((x) => x.code === o.code)?.label_key) || o.code;
  const s = useMemo(() => (sim ? stats(sim.occurrences) : null), [sim]);
  const exportCsv = () => {
    if (!sim) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([toCsv(sim.occurrences, label)], { type: 'text/csv' }));
    a.download = `simulation-${version.version}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const phaseName = (code: string | null | undefined) => (code ? labelOf(doc, (doc.phases ?? []).find((p) => p.code === code)?.label_key) || code : '—');

  return (
    <section className="pc-section" aria-labelledby="sec-sim">
      <div className="pc-sec-head">
        <div>
          <h2 id="sec-sim">{t('parc.sim.title')}</h2>
          <p className="pc-muted">{t('parc.sim.sub')}</p>
        </div>
      </div>
      <form
        className="pc-simform"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) m.mutate();
        }}
      >
        <h3>{t('parc.sim.lot')}</h3>
        <div className="pc-form pc-form-row">
          <TextField label={t('parc.sim.start')} mono value={start} maxLength={10} error={start && !DATE.test(start) ? t('parc.sim.bad') : undefined} onChange={setStart} />
          <TextField label={t('parc.sim.today')} mono value={now} maxLength={10} error={now && !DATE.test(now) ? t('parc.sim.bad') : undefined} onChange={setNow} />
          <NumField label={t('parc.sim.count')} integer min={1} value={count} onChange={setCount} />
          <SelectField label={t('parc.sim.currency')} value={cur || (currencies[0] ?? '')} onChange={(v) => setCur(v)} options={currencies.map((c) => ({ value: c, label: c }))} />
        </div>
        <button type="submit" className="btn btn-primary" disabled={!valid || m.isPending}>
          {t('parc.sim.run')}
        </button>
      </form>
      {error && (
        <p className="pc-banner pc-banner-err" role="alert">
          {error}
        </p>
      )}
      {m.isPending && (
        <div role="status" aria-label={t('parc.sim.running')}>
          <SkeletonRows rows={5} cols={5} />
        </div>
      )}
      {!sim && !m.isPending && <p className="pc-muted">{t('parc.sim.help')}</p>}
      {sim && s && (
        <>
          <dl className="pc-stats">
            <div>
              <dt>{t('parc.sim.phase')}</dt>
              <dd>{sim.phase.code ? `${phaseName(sim.phase.code)} · J${sim.phase.day}` : `${t('parc.sim.phase.none')} · J${sim.phase.day}`}</dd>
            </div>
            <div>
              <dt>{t('parc.sim.occurrences')}</dt>
              <dd>{num(s.total)}</dd>
            </div>
            <div>
              <dt>{t('parc.sim.onTime')}</dt>
              <dd>{s.onTime === null ? '—' : pct(s.onTime, 0)}</dd>
            </div>
            <div>
              <dt>{t('parc.sim.lateAvg')}</dt>
              <dd>{t('parc.sim.days', { n: num(s.lateAvg, 1) })}</dd>
            </div>
            <div>
              <dt>{t('parc.sim.missedCritical')}</dt>
              <dd>{num(s.missedCritical)}</dd>
            </div>
          </dl>
          <div className="pc-sec-head">
            <div>
              <h3>{t('parc.sim.tasks', { n: String(sim.occurrences.length) })}</h3>
              <p className="pc-muted">{t('parc.sim.sorted')}</p>
            </div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={exportCsv}>
              {t('parc.sim.csv')}
            </button>
          </div>
          <div className="pc-table-wrap">
            <table className="pc-table">
              <caption className="sr-only">{t('parc.sim.tasks', { n: String(sim.occurrences.length) })}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('parc.sim.col.due')}</th>
                  <th scope="col">{t('parc.sim.col.occurrence')}</th>
                  <th scope="col">{t('parc.sim.col.phase')}</th>
                  <th scope="col">{t('parc.sim.col.window')}</th>
                  <th scope="col">{t('parc.sim.col.status')}</th>
                </tr>
              </thead>
              <tbody>
                {sim.occurrences.map((o) => (
                  <tr key={o.key}>
                    <td className="pc-mono">{o.due_date}</td>
                    <td>
                      {label(o)}
                      <span className="pc-code">{o.key}</span>
                    </td>
                    <td>{phaseName(o.phase)}</td>
                    <td className="pc-mono">
                      {o.window_start.slice(5)} → {o.window_end.slice(5)}
                    </td>
                    <td>
                      <span className={`pc-occ pc-occ-${o.status}`}>{t(`parc.occ.${o.status as OccurrenceStatus}`)}</span>
                      {o.critical && <span className="pc-crit pc-crit-on">{t('parc.sim.critical')}</span>}
                      {o.ajuste && <span className="pc-crit">{t('parc.sim.adjusted')}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="pc-two">
            <section aria-labelledby="sim-rem">
              <h3 id="sim-rem">{t('parc.sim.reminders')}</h3>
              {sim.reminders.length === 0 ? (
                <p className="pc-muted">{t('parc.sim.reminders.none')}</p>
              ) : (
                <ul className="pc-rem">
                  {sim.reminders.map((r, i) => (
                    <li key={i}>
                      <span className="pc-mono">{r.date}</span> {labelOf(doc, (doc.tasks ?? []).find((x) => x.code === r.code)?.label_key) || r.code}{' '}
                      <span className="pc-muted">{t(`parc.sim.reminder.${r.kind}`) === `parc.sim.reminder.${r.kind}` ? r.kind : t(`parc.sim.reminder.${r.kind}`)} · {r.channel}</span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="pc-hint">{t('parc.sim.reminders.note')}</p>
            </section>
            <section aria-labelledby="sim-bud">
              <h3 id="sim-bud">{t('parc.sim.budget')}</h3>
              <dl className="pc-kv">
                <dt>{t('parc.budget.costs')}</dt>
                <dd>{fmtMoney(sim.budget.costs, sim.budget.currency)}</dd>
                <dt>{t('parc.budget.revenues')}</dt>
                <dd>{fmtMoney(sim.budget.revenues, sim.budget.currency)}</dd>
                <dt>{t('parc.budget.margin')}</dt>
                <dd className="pc-strong">{fmtMoney(sim.budget.margin, sim.budget.currency)}</dd>
              </dl>
              <h3>{t('parc.sim.ignored')}</h3>
              <p className="pc-muted">{t('parc.sim.ignored.n', { a: String(sim.adjustments.ignored), b: String(sim.adjustments.orphan) })}</p>
            </section>
          </div>
        </>
      )}
    </section>
  );
}
