import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import { parcoursConsole, type OrgMessagingDto, type OrgMessagingView } from '../../api/parcoursConsole';
import { Card, ErrorState, FieldErrors, SkeletonRows, useToast } from '../../components/ui';
import { money } from '../../lib/format';
import { t } from '../../lib/i18n';
import { bpText, fromMinor, tOr, toMinor } from './logic';
import './i18n';

interface Form {
  before: string;
  atClose: boolean;
  after: string;
  perDay: string;
  relances: string;
  from: string;
  to: string;
  budget: string;
}
type Errs = Partial<Record<keyof Form, string>>;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const formOf = (d: OrgMessagingDto, currency: string): Form => ({
  before: String(d.reminders.before_open_days),
  atClose: d.reminders.at_close,
  after: String(d.reminders.after_close_days),
  perDay: String(d.limits.external_per_farm_day),
  relances: String(d.limits.max_relances_per_task),
  from: d.limits.quiet_hours.from,
  to: d.limits.quiet_hours.to,
  budget: d.monthly_budget ? fromMinor(d.monthly_budget.amount_minor, d.monthly_budget.currency || currency) : '',
});

/** Controles locaux : le plafond vient du serveur (ceilings) ; le serveur revalide toujours (PARC-QUOTA-PLAFOND). */
export function validateMessaging(f: Form, ceilings: OrgMessagingView['ceilings'], currency: string): Errs {
  const e: Errs = {};
  const int = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s) : null);
  for (const k of ['before', 'after'] as const) {
    const n = int(f[k]);
    if (n === null) e[k] = t('porg.msg.err.number');
    else if (n > 30) e[k] = t('porg.msg.err.max', { max: '30' });
  }
  const pd = int(f.perDay);
  if (pd === null) e.perDay = t('porg.msg.err.number');
  else if (pd > ceilings.external_per_farm_day) e.perDay = t('porg.msg.err.max', { max: String(ceilings.external_per_farm_day) });
  const rl = int(f.relances);
  if (rl === null) e.relances = t('porg.msg.err.number');
  else if (rl > ceilings.max_relances_per_task) e.relances = t('porg.msg.err.max', { max: String(ceilings.max_relances_per_task) });
  if (!TIME.test(f.from)) e.from = t('porg.msg.err.time');
  if (!TIME.test(f.to)) e.to = t('porg.msg.err.time');
  if (!e.from && !e.to && f.from === f.to) e.from = t('porg.msg.err.quiet');
  if (f.budget.trim() !== '' && toMinor(f.budget, currency) === null) e.budget = t('porg.msg.err.amount');
  return e;
}

function Editor({ orgId, view }: { orgId: string; view: OrgMessagingView }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState<Form>(() => formOf(view.effective, view.usage.total_cost.currency));
  const [shown, setShown] = useState(false);
  useEffect(() => setF(formOf(view.effective, view.usage.total_cost.currency)), [view]);
  const currency = view.usage.total_cost.currency;
  const errs = validateMessaging(f, view.ceilings, currency);
  const save = useMutation({
    mutationFn: () => {
      const base = view.effective;
      const dto: OrgMessagingDto = {
        reminders: { ...base.reminders, before_open_days: Number(f.before), at_close: f.atClose, after_close_days: Number(f.after) },
        limits: { external_per_farm_day: Number(f.perDay), max_relances_per_task: Number(f.relances), quiet_hours: { from: f.from, to: f.to } },
        monthly_budget: f.budget.trim() === '' ? null : { amount_minor: toMinor(f.budget, currency) as number, currency },
      };
      return parcoursConsole.putMessaging(orgId, dto);
    },
    onSuccess: (v) => {
      toast(t('porg.msg.saved'));
      qc.setQueryData(['porg-messaging', orgId], v);
    },
  });
  const issues = save.error instanceof ApiError && save.error.code === 'PARC-QUOTA-PLAFOND' ? ((save.error.details?.issues as { path: string; message: string }[] | undefined) ?? []) : null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShown(true);
    if (Object.keys(errs).length === 0) save.mutate();
  };
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const field = (k: keyof Form, label: string, props: { width?: number; type?: string; mono?: boolean } = {}) => (
    <div className="field">
      <label htmlFor={`msg-${k}`}>{label}</label>
      <input
        id={`msg-${k}`}
        className={`input${props.mono ? ' mono' : ''}`}
        style={{ width: props.width ?? 110 }}
        inputMode={props.type === 'time' ? undefined : 'numeric'}
        value={f[k] as string}
        onChange={(e) => set(k, e.target.value as never)}
        aria-invalid={shown && !!errs[k]}
        aria-describedby={shown && errs[k] ? `msg-${k}-err` : undefined}
      />
      {shown && errs[k] && <span id={`msg-${k}-err`} className="field-err">{errs[k]}</span>}
    </div>
  );
  const u = view.usage;
  return (
    <>
      <p className="muted small" style={{ marginTop: 0 }}>
        {view.source.level === 'pays' ? t('porg.msg.source.pays') : t('porg.msg.source.org', { v: view.source.pack_version ?? '—', status: view.source.status ? tOr(`porg.msg.status.${view.source.status}`, view.source.status) : '—' })}
      </p>
      <form onSubmit={submit} noValidate className="stack">
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="h-sm">{t('porg.msg.reminders')}</legend>
          {field('before', t('porg.msg.before'))}
          <label className="method">
            <input type="checkbox" checked={f.atClose} onChange={(e) => set('atClose', e.target.checked)} />
            <span>{t('porg.msg.atclose')}</span>
          </label>
          {field('after', t('porg.msg.after'))}
        </fieldset>
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="h-sm">{t('porg.msg.limits')}</legend>
          {field('perDay', t('porg.msg.perday', { max: String(view.ceilings.external_per_farm_day) }))}
          {field('relances', t('porg.msg.relances', { max: String(view.ceilings.max_relances_per_task) }))}
          <div className="row" style={{ alignItems: 'flex-start' }}>
            <span className="label">{t('porg.msg.quiet')}</span>
            {field('from', t('porg.msg.quiet.from'), { width: 90, mono: true, type: 'time' })}
            {field('to', t('porg.msg.quiet.to'), { width: 90, mono: true, type: 'time' })}
          </div>
          {field('budget', t('porg.msg.budget', { cur: currency }), { width: 160, mono: true })}
          <span className="cell-sub">{t('porg.msg.budget.help')}</span>
        </fieldset>
        {shown && Object.keys(errs).length > 0 && <p className="form-error" role="alert">{t('porg.msg.errors', { n: String(Object.keys(errs).length) })}</p>}
        {issues ? (
          <div className="form-error" role="alert">
            <p>{t('porg.msg.ceiling')}</p>
            <ul>
              {issues.map((i, n) => (
                <li key={n}>{i.message}</li>
              ))}
            </ul>
          </div>
        ) : (
          <FieldErrors error={save.error} />
        )}
        <div className="row">
          <button type="submit" className="btn btn-primary" disabled={save.isPending}>
            {save.isPending ? t('porg.msg.saving') : t('porg.msg.save')}
          </button>
        </div>
      </form>

      <h4 className="h-sm" style={{ marginTop: 20 }}>{t('porg.msg.usage', { month: u.month })}</h4>
      <div className="table-wrap">
        <table className="table table-stack">
          <caption className="sr-only">{t('porg.msg.usage.caption')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('porg.msg.col.channel')}</th>
              <th scope="col">{t('porg.msg.col.messages')}</th>
              <th scope="col">{t('porg.msg.col.cost')}</th>
            </tr>
          </thead>
          <tbody>
            {u.by_channel.map((c) => (
              <tr key={c.channel}>
                <td>{tOr(`porg.msg.channel.${c.channel}`, c.channel)}</td>
                <td className="num">{c.messages}</td>
                <td className="num">{money(c.cost.amount_minor, c.cost.currency)}</td>
              </tr>
            ))}
            <tr>
              <th scope="row">{t('porg.msg.total')}</th>
              <td className="num">{u.by_channel.reduce((n, c) => n + c.messages, 0)}</td>
              <td className="num"><b>{money(u.total_cost.amount_minor, u.total_cost.currency)}</b></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p style={{ margin: '8px 0 0' }}>
        {u.budget ? t('porg.msg.budget.used', { pct: u.budget_used_bp === null ? '—' : bpText(u.budget_used_bp), budget: money(u.budget.amount_minor, u.budget.currency) }) : t('porg.msg.budget.none')}
      </p>
      <p className="muted" style={{ margin: '4px 0 0' }}>{t('porg.msg.refused', { n: String(u.refused) })}</p>
    </>
  );
}

export default function MessagingCard({ orgId, enabled }: { orgId: string; period?: string; enabled: boolean }) {
  const q = useQuery({ queryKey: ['porg-messaging', orgId], queryFn: () => parcoursConsole.messaging(orgId), enabled });
  return (
    <Card id="porg-messaging" title={t('porg.msg.title')} padded>
      <p className="muted small" style={{ marginTop: 0 }}>{t('porg.msg.sub')}</p>
      {!enabled ? (
        <p className="muted">{t('porg.denied')}</p>
      ) : q.isLoading ? (
        <SkeletonRows rows={4} cols={3} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.data ? (
        <Editor orgId={orgId} view={q.data} />
      ) : null}
    </Card>
  );
}
