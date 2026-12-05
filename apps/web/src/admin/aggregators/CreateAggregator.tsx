import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { aggApi, type PaymentTemplate } from '../../api/aggregators';
import { ApiError } from '../../api/client';
import { Dialog, EmptyState, ErrorState, SkeletonRows, useToast } from '../../components/ui';
import { t } from '../../lib/i18n';
import { ActionError, methodLabel, newId, tOr } from './common';
import { useCountries } from './packs';

const CODE_RE = /^[a-z0-9][a-z0-9_-]{1,40}$/;

/** 409 PAY-AGG-CODE : code deja pris (details.reason : base = en base, fichier = connecteur du fichier sans mask_file_connector). */
export const isCodeConflict = (e: unknown): e is ApiError => e instanceof ApiError && e.status === 409 && e.rule === 'PAY-AGG-CODE';

/** Code propose a partir du modele : minuscules, chiffres, - et _. */
export const suggestCode = (templateCode: string, taken: string[]): string => {
  const base = templateCode.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 36) || 'agregateur';
  if (!taken.includes(base)) return base;
  for (let i = 2; i < 100; i++) if (!taken.includes(`${base}-${i}`)) return `${base}-${i}`;
  return base;
};

/** Creation d'un agregateur depuis un modele (GET /admin/payment-templates). Seuls les parametres sont saisis ; les secrets s'ecrivent ensuite sur la fiche. */
export default function CreateAggregator({ open, takenCodes, onClose }: { open: boolean; takenCodes: string[]; onClose: () => void }) {
  const qc = useQueryClient();
  const countries = useCountries();
  const toast = useToast();
  const nav = useNavigate();
  const q = useQuery({ queryKey: ['admin-payment-templates'], queryFn: aggApi.templates, select: (x) => x.data ?? [], enabled: open });
  const [id, setId] = useState(newId);
  const [tplCode, setTplCode] = useState('');
  const [label, setLabel] = useState('');
  const [code, setCode] = useState('');
  const [codeEdited, setCodeEdited] = useState(false);
  const [params, setParams] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState(false);
  /** Code refuse par le serveur (409 PAY-AGG-CODE, reason base) : l'erreur reste sur le champ tant que le code n'a pas change. */
  const [takenCode, setTakenCode] = useState<string | null>(null);
  /** Code d'un connecteur du fichier (409 reason fichier) : en attente de la confirmation du remplacement. */
  const [maskCode, setMaskCode] = useState<string | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) {
      setTakenCode(null);
      setMaskCode(null);
      setId(newId());
      setTplCode('');
      setLabel('');
      setCode('');
      setCodeEdited(false);
      setParams({});
      setTouched(false);
    }
  }, [open]);
  const tpl: PaymentTemplate | undefined = useMemo(() => q.data?.find((x) => x.code === tplCode), [q.data, tplCode]);
  const create = useMutation({
    // `mask` : le connecteur du fichier de meme code est remplace (mask_file_connector) ; meme id, la creation reste idempotente
    mutationFn: (mask: boolean) => {
      const given = Object.fromEntries(Object.entries(params).filter(([, v]) => v.trim() !== '').map(([k, v]) => [k, v.trim()]));
      return aggApi.create({ id, code, label: label.trim(), source: 'modele', template_code: tplCode, params: given, ...(mask ? { mask_file_connector: true } : {}) });
    },
    onError: (e) => {
      if (isCodeConflict(e)) {
        if (e.details?.reason === 'fichier') setMaskCode(code);
        else {
          setMaskCode(null);
          setTakenCode(code);
          setTimeout(() => codeRef.current?.focus(), 0);
        }
      } else setMaskCode(null);
    },
    onSuccess: (a) => {
      setMaskCode(null);
      toast(t('agg.create.done'));
      qc.invalidateQueries({ queryKey: ['admin-aggregators'] });
      onClose();
      nav(`/admin/agregateurs/${encodeURIComponent(a.code)}`);
    },
  });
  const pick = (c: string) => {
    setTplCode(c);
    setParams({});
    const found = q.data?.find((x) => x.code === c);
    if (found) {
      if (!label) setLabel(found.label);
      if (!codeEdited) setCode(suggestCode(found.code, takenCodes));
    }
  };
  const paramFields = (tpl?.fields ?? []).filter((f) => f.kind === 'param');
  const secretFields = (tpl?.fields ?? []).filter((f) => f.kind === 'secret');
  const bad = {
    template: !tpl,
    label: label.trim().length < 2 || label.trim().length > 80,
    code: !CODE_RE.test(code),
    params: paramFields.filter((f) => f.required && !(params[f.name] ?? '').trim()).map((f) => f.name),
  };
  const invalid = bad.template || bad.label || bad.code || bad.params.length > 0;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (invalid || create.isPending) return;
    create.mutate(false);
  };
  const close = () => {
    create.reset();
    onClose();
  };
  const codeErr = touched && bad.code ? t('agg.create.code.bad') : takenCode !== null && takenCode === code ? t('agg.create.code.taken') : create.error instanceof ApiError ? create.error.fields?.code : undefined;
  const cancelMask = () => {
    setMaskCode(null);
    create.reset();
    setTimeout(() => codeRef.current?.focus(), 0);
  };
  return (
    <>
    <Dialog
      open={open && maskCode === null}
      onClose={close}
      size="md"
      title={t('agg.create.title')}
      description={t('agg.create.body')}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={close}>
            {t('agg.cancel')}
          </button>
          <button type="submit" form="agg-create-form" className="btn btn-primary" disabled={create.isPending || q.isLoading || q.isError || (q.data ?? []).length === 0} aria-busy={create.isPending}>
            {create.isPending ? t('agg.busy') : t('agg.create.confirm')}
          </button>
        </>
      }
    >
      {q.isLoading ? (
        <div role="status" aria-live="polite">
          <span className="sr-only">{t('agg.create.loading')}</span>
          <SkeletonRows rows={3} cols={2} />
        </div>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (q.data ?? []).length === 0 ? (
        <EmptyState title={t('agg.create.empty.title')}>{t('agg.create.empty.body')}</EmptyState>
      ) : (
        <form id="agg-create-form" className="stack" onSubmit={submit} noValidate>
          <div className="field">
            <label htmlFor="agg-create-template">{t('agg.create.template')}</label>
            <select id="agg-create-template" className="input" value={tplCode} onChange={(e) => pick(e.target.value)} aria-invalid={touched && bad.template} aria-describedby={touched && bad.template ? 'agg-create-template-err' : undefined} data-autofocus>
              <option value="">{t('agg.create.template.pick')}</option>
              {(q.data ?? []).map((x) => (
                <option key={x.code} value={x.code}>
                  {x.label}
                </option>
              ))}
            </select>
            {touched && bad.template && (
              <span id="agg-create-template-err" className="field-err">
                {t('agg.create.template.bad')}
              </span>
            )}
          </div>
          {tpl && (
            <div className="note" id="agg-create-info">
              {tpl.description && <p>{tpl.description}</p>}
              <p>{t('agg.create.methods', { list: tpl.methods.map((m) => methodLabel(countries, m)).join(', ') || '—' })}</p>
              <p>{t('agg.create.hosts', { list: tpl.hosts.join(', ') || '—' })}</p>
              <p>{t('agg.create.modes', { list: tpl.modes.map((m) => tOr(`agg.mode.${m}`, t('agg.mode.unknown'))).join(', ') })}</p>
              {tpl.egress_ip_required && <p>{t('agg.create.ip')}</p>}
              {(tpl.notes ?? []).map((n) => (
                <p key={n}>{n}</p>
              ))}
              {tpl.docs_url && /^https:\/\//.test(tpl.docs_url) && (
                <p>
                  <a href={tpl.docs_url} target="_blank" rel="noopener noreferrer">
                    {t('agg.create.docs')}
                  </a>
                </p>
              )}
            </div>
          )}
          <div className="field">
            <label htmlFor="agg-create-label">{t('agg.create.label')}</label>
            <input id="agg-create-label" className="input" maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} aria-invalid={touched && bad.label} aria-describedby="agg-create-label-help" />
            <span id="agg-create-label-help" className={touched && bad.label ? 'field-err' : 'muted small'}>
              {touched && bad.label ? t('agg.create.label.bad') : t('agg.create.label.help')}
            </span>
          </div>
          <div className="field">
            <label htmlFor="agg-create-code">{t('agg.create.code')}</label>
            <input
              id="agg-create-code"
              ref={codeRef}
              className="input mono"
              maxLength={41}
              value={code}
              onChange={(e) => (setCode(e.target.value), setCodeEdited(true))}
              aria-invalid={!!codeErr}
              aria-describedby="agg-create-code-help"
              autoCapitalize="off"
              spellCheck={false}
            />
            <span id="agg-create-code-help" className={codeErr ? 'field-err' : 'muted small'}>
              {codeErr ?? t('agg.create.code.help')}
            </span>
          </div>
          {paramFields.length > 0 && (
            <fieldset className="stack">
              <legend>{t('agg.create.params')}</legend>
              {paramFields.map((f) => {
                const missing = touched && bad.params.includes(f.name);
                return (
                  <div className="field" key={f.name}>
                    <label htmlFor={`agg-create-p-${f.name}`}>
                      {f.label}
                      {f.required ? ` (${t('agg.create.required')})` : ''}
                    </label>
                    <input id={`agg-create-p-${f.name}`} className="input" maxLength={500} value={params[f.name] ?? ''} onChange={(e) => setParams((p) => ({ ...p, [f.name]: e.target.value }))} aria-invalid={missing} aria-describedby={`agg-create-p-${f.name}-help`} />
                    <span id={`agg-create-p-${f.name}-help`} className={missing ? 'field-err' : 'muted small'}>
                      {missing ? t('agg.create.param.bad') : (f.help ?? '')}
                    </span>
                  </div>
                );
              })}
            </fieldset>
          )}
          {secretFields.length > 0 && (
            <section aria-labelledby="agg-create-secrets">
              <h3 id="agg-create-secrets" className="card-title" style={{ fontSize: 15, marginBottom: 4 }}>
                {t('agg.create.secrets')}
              </h3>
              <p className="muted small">{t('agg.create.secrets.help')}</p>
              <ul>
                {secretFields.map((f) => (
                  <li key={f.name}>
                    {f.label} <span className="mono">({f.name})</span>
                    {f.env && <span className="muted small"> — {t(f.env_present ? 'agg.create.env.present' : 'agg.create.env.absent', { env: f.env })}</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <ActionError error={isCodeConflict(create.error) ? null : create.error} hideFields />
        </form>
      )}
    </Dialog>
    <Dialog
      open={open && maskCode !== null}
      onClose={cancelMask}
      size="sm"
      title={t('agg.create.mask.title')}
      description={t('agg.create.mask.body', { code: maskCode ?? '' })}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={cancelMask} data-autofocus>
            {t('agg.create.mask.cancel')}
          </button>
          <button type="button" className="btn btn-primary" disabled={create.isPending} aria-busy={create.isPending} onClick={() => create.mutate(true)}>
            {create.isPending ? t('agg.busy') : t('agg.create.mask.confirm')}
          </button>
        </>
      }
    >
      <ActionError error={isCodeConflict(create.error) ? null : create.error} hideFields />
    </Dialog>
    </>
  );
}
