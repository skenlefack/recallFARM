/** C05 · Parametres ajustables et bornes (montants par devise, entiers d'unite mineure), budget et apercu de marge. */
import { useState } from 'react';
import type { BudgetLineDoc, MoneyBounds, ParamDoc, ParamType } from '../../../api/parcours';
import { t } from '../../../lib/i18n';
import { num } from '../../../lib/format';
import { budgetCurrencies, budgetPreview, fmtMoney, labelOf } from '../model';
import { ListEditor, sourcesColumn } from '../ListEditor';
import { CheckField, NumField, SelectField, TextField } from '../parts';
import { useEditor } from '../useDraft';

const TYPES: ParamType[] = ['integer', 'decimal', 'money', 'choice'];
const CURRENCY_RE = /^[A-Z]{3}$/;

/** Miroir cote console du controle du moteur (defaut dans les bornes) : retour immediat, le serveur revalide toujours. */
export function paramProblems(p: ParamDoc): string | null {
  if ((p.type === 'integer' || p.type === 'decimal') && typeof p.default === 'number' && p.min !== undefined && p.max !== undefined && (p.default < p.min || p.default > p.max)) {
    return t('parc.param.outOfRange', { v: String(p.default), min: String(p.min), max: String(p.max) });
  }
  return null;
}

function MoneyEditor({ p, patch, disabled }: { p: ParamDoc; patch: (x: Partial<ParamDoc>) => void; disabled: boolean }) {
  const [cur, setCur] = useState('');
  const by = p.by_currency ?? {};
  const setBounds = (c: string, part: Partial<MoneyBounds>) => patch({ by_currency: { ...by, [c]: { ...by[c], ...part } } });
  const bad = cur !== '' && !CURRENCY_RE.test(cur);
  return (
    <fieldset className="pc-fs pc-wide">
      <legend>{t('parc.param.money')}</legend>
      {Object.keys(by).map((c) => (
        <div key={c} className="pc-money">
          <strong className="pc-mono">{c}</strong>
          <NumField label={`${c} · ${t('parc.param.col.default')}`} integer min={0} value={by[c].default} disabled={disabled} onChange={(v) => setBounds(c, { default: v ?? 0 })} />
          <NumField label={`${c} · ${t('parc.param.col.min')}`} integer min={0} value={by[c].min} disabled={disabled} onChange={(v) => setBounds(c, { min: v })} />
          <NumField label={`${c} · ${t('parc.param.col.max')}`} integer min={0} value={by[c].max} disabled={disabled} onChange={(v) => setBounds(c, { max: v })} />
          <button
            type="button"
            className="pc-ib pc-ib-del"
            disabled={disabled || Object.keys(by).length <= 1}
            aria-label={t('parc.param.currency.del', { cur: c })}
            onClick={() => {
              const next = { ...by };
              delete next[c];
              patch({ by_currency: next });
            }}
          >
            ×
          </button>
          <p className="pc-hint">{t('parc.param.minor', { cur: c })}</p>
        </div>
      ))}
      <div className="pc-money-add">
        <TextField label={t('parc.param.currency.code')} mono value={cur} maxLength={3} disabled={disabled} error={bad ? t('parc.param.currency.bad') : undefined} onChange={(v) => setCur(v.toUpperCase())} />
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={disabled || !CURRENCY_RE.test(cur) || cur in by}
          onClick={() => {
            patch({ by_currency: { ...by, [cur]: { default: 0 } } });
            setCur('');
          }}
        >
          + {t('parc.param.currency.add')}
        </button>
      </div>
    </fieldset>
  );
}

export function Params() {
  const { doc, readOnly } = useEditor();
  const problems = (doc.params ?? []).map((p) => ({ p, msg: paramProblems(p) })).filter((x) => x.msg);
  return (
    <ListEditor<ParamDoc>
      id="sec-parametres"
      listKey="params"
      issuePrefix="params"
      title={t('parc.param.title')}
      help={t('parc.param.help')}
      addLabel={t('parc.param.add')}
      emptyHelp={t('parc.param.empty')}
      newCodeBase="nouveau_parametre"
      nameOf={(x, d) => labelOf(d, x.label_key) || x.code}
      fieldKeys={['default', 'min', 'max']}
      makeNew={(d, code) => {
        const key = `param.${code}`;
        return {
          item: { code, type: 'integer', default: 0, min: 0, max: 0, adjustable: false, label_key: key, sources: d.sources?.[0] ? [d.sources[0].code] : [] } as ParamDoc,
          doc: { ...d, i18n: { ...(d.i18n ?? {}), fr: { ...(d.i18n?.fr ?? {}), [key]: t('parc.param.add') } } },
        };
      }}
      columns={[
        { header: t('parc.param.col.param'), cell: (x, d) => sourcesColumn<ParamDoc>(d).cell(x, d) },
        { header: t('parc.param.col.type'), cell: (x) => t(`parc.param.type.${x.type}`) },
        {
          header: t('parc.param.col.default'),
          cell: (x) => (x.type === 'money' ? <MoneyCol p={x} k="default" /> : <span className="pc-mono">{x.default === undefined ? '—' : typeof x.default === 'number' ? num(x.default, Number.isInteger(x.default) ? 0 : 2) : x.default}</span>),
        },
        { header: t('parc.param.col.min'), cell: (x) => (x.type === 'money' ? <MoneyCol p={x} k="min" /> : x.min === undefined ? '—' : num(x.min, Number.isInteger(x.min) ? 0 : 2)) },
        { header: t('parc.param.col.max'), cell: (x) => (x.type === 'money' ? <MoneyCol p={x} k="max" /> : x.max === undefined ? '—' : num(x.max, Number.isInteger(x.max) ? 0 : 2)) },
        { header: t('parc.param.col.unit'), cell: (x) => x.unit ?? '—' },
        { header: t('parc.param.col.adjustable'), cell: (x) => (x.adjustable ? t('parc.param.yes') : t('parc.param.no')) },
      ]}
      below={
        problems.length > 0 ? (
          <div className="pc-banner pc-banner-err" role="alert"><ul>
            {problems.map(({ p, msg }) => (
              <li key={p.code}>
                {labelOf(doc, p.label_key) || p.code} : {msg} <code>params[{p.code}].default · param_default_out_of_range</code>
              </li>
            ))}
          </ul></div>
        ) : null
      }
      renderForm={(x, patch) => {
        const msg = paramProblems(x);
        const numeric = x.type === 'integer' || x.type === 'decimal';
        const int = x.type === 'integer';
        return (
          <>
            <SelectField<ParamType>
              label={t('parc.param.col.type')}
              value={x.type}
              disabled={readOnly}
              onChange={(v) => {
                if (!v || v === x.type) return;
                const keep = { default: undefined, min: undefined, max: undefined, values: undefined, by_currency: undefined };
                patch(v === 'money' ? { ...keep, type: v, by_currency: budgetCurrencies(doc)[0] ? { [budgetCurrencies(doc)[0]]: { default: 0 } } : {} } : v === 'choice' ? { ...keep, type: v, values: ['a'], default: 'a' } : { ...keep, type: v, default: 0, min: 0, max: 0 });
              }}
              options={TYPES.map((k) => ({ value: k, label: t(`parc.param.type.${k}`) }))}
            />
            {numeric && (
              <>
                <NumField label={t('parc.param.col.default')} integer={int} value={typeof x.default === 'number' ? x.default : undefined} disabled={readOnly} error={msg ?? undefined} onChange={(v) => patch({ default: v ?? 0 })} />
                <NumField label={t('parc.param.col.min')} integer={int} value={x.min} disabled={readOnly} onChange={(v) => patch({ min: v ?? 0 })} />
                <NumField label={t('parc.param.col.max')} integer={int} value={x.max} disabled={readOnly} onChange={(v) => patch({ max: v ?? 0 })} />
              </>
            )}
            {x.type !== 'choice' && <NumField label={t('parc.param.step')} integer min={1} max={1_000_000_000} value={x.step} hint={t(`parc.param.step.${x.type}`)} disabled={readOnly} onChange={(v) => patch({ step: v })} />}
            {x.type === 'money' && <MoneyEditor p={x} patch={patch} disabled={readOnly} />}
            {x.type === 'choice' && (
              <>
                <TextField label={t('parc.param.values')} mono wide value={(x.values ?? []).join(', ')} disabled={readOnly} onChange={(v) => patch({ values: v.split(',').map((s) => s.trim()).filter(Boolean) })} />
                <TextField label={t('parc.param.col.default')} mono value={typeof x.default === 'string' ? x.default : ''} disabled={readOnly} onChange={(v) => patch({ default: v })} />
              </>
            )}
            <TextField label={t('parc.param.col.unit')} value={x.unit ?? ''} maxLength={20} disabled={readOnly} onChange={(v) => patch({ unit: v || undefined })} />
            <CheckField label={t('parc.param.sanitary')} checked={!!x.sanitary} disabled={readOnly} onChange={(v) => patch({ sanitary: v || undefined, adjustable: v ? false : x.adjustable })} />
            <CheckField label={t('parc.param.adjustable')} checked={x.adjustable} disabled={readOnly || !!x.sanitary} onChange={(v) => patch({ adjustable: v })} />
          </>
        );
      }}
    />
  );
}

function MoneyCol({ p, k }: { p: ParamDoc; k: 'default' | 'min' | 'max' }) {
  const by = p.by_currency ?? {};
  return (
    <span className="pc-mono">
      {Object.entries(by).map(([c, b]) => (
        <span key={c} className="pc-block">
          {b[k] === undefined ? '—' : fmtMoney(b[k], c)}
        </span>
      ))}
    </span>
  );
}

const lineText = (l: BudgetLineDoc) => `${l.quantity !== undefined ? num(l.quantity, Number.isInteger(l.quantity) ? 0 : 2) : (l.quantity_param ?? '?')} × ${l.price_param}`;

export function Budget() {
  const { doc, readOnly, update } = useEditor();
  const currencies = budgetCurrencies(doc);
  const [cur, setCur] = useState(currencies[0] ?? '');
  const [count, setCount] = useState<number | undefined>(1000);
  const active = currencies.includes(cur) ? cur : (currencies[0] ?? '');
  const n = count ?? 0;
  const prev = active ? budgetPreview(doc, active, Math.max(1, n)) : null;
  const numericParams = (doc.params ?? []).filter((p) => p.type === 'integer' || p.type === 'decimal');
  const moneyParams = (doc.params ?? []).filter((p) => p.type === 'money');
  const amountOf = (l: BudgetLineDoc) => {
    if (!active) return null;
    const b = budgetPreview(doc, active, Math.max(1, n));
    return b.lines.find((x) => x.code === l.code)?.amountMinor ?? null;
  };

  return (
    <ListEditor<BudgetLineDoc>
      id="sec-budget"
      listKey="budget_lines"
      issuePrefix="budget_lines"
      title={t('parc.budget.title')}
      help={doc.budget_loss_param ? t('parc.budget.basis', { n: String(n), param: doc.budget_loss_param }) : undefined}
      addLabel={t('parc.budget.add')}
      emptyHelp={t('parc.budget.empty')}
      newCodeBase="nouvelle_ligne"
      nameOf={(x, d) => labelOf(d, x.label_key) || x.code}
      fieldKeys={['quantity', 'price_param']}
      makeNew={(d, code) => {
        const key = `budget.${code}`;
        return {
          item: { code, kind: 'cout', basis: 'sujet_initial', quantity: 1, price_param: moneyParams[0]?.code ?? '', label_key: key, sources: d.sources?.[0] ? [d.sources[0].code] : [] } as BudgetLineDoc,
          doc: { ...d, i18n: { ...(d.i18n ?? {}), fr: { ...(d.i18n?.fr ?? {}), [key]: t('parc.budget.add') } } },
        };
      }}
      columns={[
        { header: t('parc.budget.col.line'), cell: (x, d) => sourcesColumn<BudgetLineDoc>(d).cell(x, d) },
        { header: t('parc.budget.col.kind'), cell: (x) => t(`parc.budget.kind.${x.kind}`) },
        { header: t('parc.budget.col.calc'), cell: (x) => <span className="pc-mono">{lineText(x)}</span> },
        { header: t('parc.budget.col.amount', { cur: active }), cell: (x) => <span className="pc-mono pc-num">{fmtMoney(amountOf(x), active)}</span> },
      ]}
      renderForm={(x, patch) => (
        <>
          <SelectField<BudgetLineDoc['kind']> label={t('parc.budget.col.kind')} value={x.kind} disabled={readOnly} onChange={(v) => v && patch({ kind: v })} options={[{ value: 'cout', label: t('parc.budget.kind.cout') }, { value: 'recette', label: t('parc.budget.kind.recette') }]} />
          <SelectField<BudgetLineDoc['basis']> label={t('parc.budget.col.calc')} value={x.basis} disabled={readOnly} onChange={(v) => v && patch({ basis: v })} options={(['sujet_initial', 'sujet_final', 'lot'] as const).map((b) => ({ value: b, label: t(`parc.budget.basis.${b}`) }))} />
          <NumField label={t('parc.budget.quantity')} value={x.quantity} disabled={readOnly} onChange={(v) => patch(v === undefined ? { quantity: undefined, quantity_param: numericParams[0]?.code } : { quantity: v, quantity_param: undefined })} />
          <SelectField label={t('parc.budget.quantityParam')} value={x.quantity_param ?? ''} disabled={readOnly} onChange={(v) => patch(v ? { quantity_param: v, quantity: undefined } : { quantity_param: undefined, quantity: 1 })} options={[{ value: '', label: '—' }, ...numericParams.map((p) => ({ value: p.code, label: p.code }))]} />
          <SelectField label={t('parc.budget.price')} value={x.price_param} disabled={readOnly} onChange={(v) => patch({ price_param: v })} options={moneyParams.map((p) => ({ value: p.code, label: p.code }))} />
          <TextField label={t('parc.task.unit')} value={x.unit ?? ''} maxLength={20} disabled={readOnly} onChange={(v) => patch({ unit: v || undefined })} />
        </>
      )}
      below={
        <section className="pc-preview" aria-labelledby="budget-preview">
          <h3 id="budget-preview">{t('parc.budget.preview')}</h3>
          {currencies.length === 0 ? (
            <p className="pc-muted">{t('parc.budget.noCurrency')}</p>
          ) : (
            <>
              <div className="pc-preview-ctl">
                <SelectField label={t('parc.budget.currency')} value={active} onChange={(v) => setCur(v)} options={currencies.map((c) => ({ value: c, label: c }))} />
                <NumField label={t('parc.budget.count')} integer min={1} value={count} onChange={setCount} />
                <SelectField label={t('parc.budget.lossParam')} value={doc.budget_loss_param ?? ''} disabled={readOnly} onChange={(v) => update((d) => ({ ...d, budget_loss_param: v || undefined }))} options={[{ value: '', label: '—' }, ...numericParams.map((p) => ({ value: p.code, label: p.code }))]} />
              </div>
              {prev && (
                <dl className="pc-kv" aria-live="polite">
                  <dt>{t('parc.budget.costs')}</dt>
                  <dd>{fmtMoney(prev.costs, prev.currency)}</dd>
                  <dt>{t('parc.budget.revenues')}</dt>
                  <dd>{fmtMoney(prev.revenues, prev.currency)}</dd>
                  <dt>{t('parc.budget.margin')}</dt>
                  <dd className="pc-strong">{fmtMoney(prev.margin, prev.currency)}</dd>
                  <dt>{t('parc.budget.perSubject')}</dt>
                  <dd>{fmtMoney(prev.perSubject, prev.currency)}</dd>
                </dl>
              )}
              {prev && prev.error && (
                <p className="pc-banner pc-banner-err" role="alert">
                  {t(`parc.budget.err.${prev.error}`)}
                </p>
              )}
              {prev && prev.missing.length > 0 && (
                <p className="pc-banner pc-banner-err" role="alert">
                  {t('parc.budget.missing', { codes: prev.missing.join(', ') })}
                </p>
              )}
              <p className="pc-hint">{t('parc.budget.note')}</p>
            </>
          )}
        </section>
      }
    />
  );
}
