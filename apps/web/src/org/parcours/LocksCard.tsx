import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import { parcoursConsole, type ParamBounds, type ParcoursLite } from '../../api/parcoursConsole';
import { Card, EmptyState, ErrorState, FieldErrors, Pill, SkeletonRows, useToast } from '../../components/ui';
import { t } from '../../lib/i18n';
import { boundsText, locksFrom, lockableParams, paramLabel, rowsFrom, tOr, validateRows, type LockRow } from './logic';
import './i18n';

const numeric = (p: ParamBounds) => p.type === 'integer' || p.type === 'decimal';

function LocksEditor({ parcours, orgId: _orgId }: { parcours: ParcoursLite; orgId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const versionId = parcours.open_version?.id;
  const version = useQuery({ queryKey: ['porg-version', versionId], queryFn: () => parcoursConsole.version(versionId as string), enabled: !!versionId });
  const globals = useQuery({ queryKey: ['porg-globals'], queryFn: () => parcoursConsole.parcoursList('global'), enabled: parcours.mode === 'surcharge' });
  const base = globals.data?.data.find((g) => g.code === parcours.code);
  const baseDetail = useQuery({ queryKey: ['porg-base', base?.id], queryFn: () => parcoursConsole.parcoursDetail(base!.id), enabled: !!base });
  const baseVersion = baseDetail.data?.versions.find((v) => v.version === base?.published_version);
  const baseDoc = baseVersion?.content;
  const params = useMemo(() => lockableParams(baseDoc), [baseDoc]);

  const [rows, setRows] = useState<LockRow[]>([]);
  const [shown, setShown] = useState(false); // erreurs montrees apres une tentative d'enregistrement
  useEffect(() => {
    setRows(rowsFrom(params, version.data?.content?.param_locks));
    setShown(false);
  }, [params, version.data?.content_hash, version.data?.content?.param_locks]);

  const errors = useMemo(() => validateRows(params, rows), [params, rows]);
  const save = useMutation({
    mutationFn: () => {
      const v = version.data!;
      const foreign = (v.content?.param_locks ?? []).filter((l) => !params.some((p) => p.code === l.code)); // verrous que cet ecran ne gere pas : conserves
      return parcoursConsole.patchVersion(v.id, { content: { ...v.content, param_locks: [...foreign, ...locksFrom(params, rows)] }, expected_content_hash: v.content_hash });
    },
    onSuccess: (v) => {
      toast(t('porg.locks.saved'));
      qc.setQueryData(['porg-version', v.id], v);
      qc.invalidateQueries({ queryKey: ['porg-parcours'] });
    },
  });

  if (parcours.mode !== 'surcharge') return <p className="muted">{t('porg.locks.copy')}</p>;
  if (!versionId) return <EmptyState title={t('porg.locks.empty.title')}>{t('porg.locks.empty.body')}</EmptyState>;
  if (version.isLoading || globals.isLoading || baseDetail.isLoading) return <SkeletonRows rows={4} cols={4} />;
  const failed = version.error ?? globals.error ?? baseDetail.error;
  if (failed) return <ErrorState error={failed} onRetry={() => (version.refetch(), globals.refetch(), baseDetail.refetch())} />;
  if (!baseDoc) return <EmptyState title={t('porg.locks.nobase.title')}>{t('porg.locks.nobase.body')}</EmptyState>;

  const editable = version.data?.status === 'brouillon';
  const set = (code: string, patch: Partial<LockRow>) => setRows((rs) => rs.map((r) => (r.code === code ? { ...r, ...patch } : r)));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShown(true);
    if (Object.keys(errors).length === 0) save.mutate();
  };
  const conflict = save.error instanceof ApiError && save.error.code === 'PARC-EMPREINTE';
  const ruleMsg = save.error instanceof ApiError && save.error.rule ? tOr(`porg.locks.rule.${save.error.rule}`, '') : '';

  return (
    <form onSubmit={submit} noValidate>
      {parcours.base_incompatible && <p className="notice" role="alert">{t('porg.locks.incompatible')}</p>}
      {!editable && <p className="notice" role="note">{t('porg.locks.readonly', { status: version.data?.status ?? '' })}</p>}
      <div className="table-wrap">
        <table className="table table-stack">
          <caption className="sr-only">{t('porg.locks.caption')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('porg.locks.col.param')}</th>
              <th scope="col">{t('porg.locks.col.platform')}</th>
              <th scope="col">{t('porg.locks.col.ours')}</th>
              <th scope="col">{t('porg.locks.col.members')}</th>
            </tr>
          </thead>
          <tbody>
            {params.map((p) => {
              const r = rows.find((x) => x.code === p.code);
              if (!r) return null;
              const label = paramLabel(baseDoc, p);
              const e = (shown && errors[p.code]) || {};
              const fieldId = `lock-${p.code}`;
              return (
                <tr key={p.code}>
                  <td>
                    {label}
                    <span className="cell-sub mono">{p.code}</span>
                  </td>
                  <td>{boundsText(p)}</td>
                  <td>
                    {numeric(p) ? (
                      r.locked ? (
                        <>
                          <label htmlFor={`${fieldId}-v`} className="sr-only">{t('porg.locks.value', { param: label })}</label>
                          <input id={`${fieldId}-v`} className="input input-sm mono" style={{ width: 90 }} inputMode="decimal" value={r.value} disabled={!editable} onChange={(ev) => set(p.code, { value: ev.target.value })} aria-invalid={!!e.value} aria-describedby={e.value ? `${fieldId}-err` : undefined} />
                          {p.unit && <span className="cell-sub">{t('porg.locks.fixed', { v: `${r.value} ${p.unit}` })}</span>}
                          {e.value && <span id={`${fieldId}-err`} className="field-err" role="alert">{e.value}</span>}
                        </>
                      ) : (
                        <>
                          <span className="row" style={{ flexWrap: 'nowrap', gap: 6 }}>
                            <label htmlFor={`${fieldId}-min`} className="sr-only">{t('porg.locks.min', { param: label })}</label>
                            <input id={`${fieldId}-min`} className="input input-sm mono" style={{ width: 80 }} inputMode="decimal" value={r.min} disabled={!editable} onChange={(ev) => set(p.code, { min: ev.target.value })} aria-invalid={!!e.min} aria-describedby={e.min ? `${fieldId}-err` : undefined} />
                            <span aria-hidden="true">–</span>
                            <label htmlFor={`${fieldId}-max`} className="sr-only">{t('porg.locks.max', { param: label })}</label>
                            <input id={`${fieldId}-max`} className="input input-sm mono" style={{ width: 80 }} inputMode="decimal" value={r.max} disabled={!editable} onChange={(ev) => set(p.code, { max: ev.target.value })} aria-invalid={!!e.max} aria-describedby={e.max ? `${fieldId}-err` : undefined} />
                            {p.unit && <span className="muted">{p.unit}</span>}
                          </span>
                          {(e.min || e.max) && <span id={`${fieldId}-err`} className="field-err" role="alert">{e.min ?? e.max}</span>}
                        </>
                      )
                    ) : (
                      <span className="muted">{boundsText(p)}</span>
                    )}
                  </td>
                  <td>
                    <label className="method">
                      <input type="checkbox" checked={r.locked} disabled={!editable} onChange={(ev) => set(p.code, { locked: ev.target.checked })} aria-label={r.locked ? t('porg.locks.unlock', { param: label }) : t('porg.locks.lock', { param: label })} />
                      <Pill tone={r.locked ? 'warn' : 'neutral'}>{r.locked ? t('porg.locks.locked') : t('porg.locks.free')}</Pill>
                    </label>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {conflict ? (
        <p className="form-error" role="alert">
          {t('porg.locks.conflict')}{' '}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => (save.reset(), version.refetch())}>
            {t('porg.locks.conflict.reload')}
          </button>
        </p>
      ) : ruleMsg ? (
        <p className="form-error" role="alert">{ruleMsg}</p>
      ) : (
        <FieldErrors error={save.error} />
      )}
      <div className="row" style={{ marginTop: 12 }}>
        <button type="submit" className="btn btn-primary" disabled={!editable || save.isPending}>
          {save.isPending ? t('porg.locks.saving') : t('porg.locks.save')}
        </button>
      </div>
    </form>
  );
}

export default function LocksCard({ orgId, enabled }: { orgId: string; enabled: boolean }) {
  const list = useQuery({ queryKey: ['porg-parcours', orgId], queryFn: () => parcoursConsole.parcoursList('org'), enabled });
  const [sel, setSel] = useState<string>('');
  const items = list.data?.data ?? [];
  const current = items.find((p) => p.id === sel) ?? items[0];
  return (
    <Card id="porg-locks" title={t('porg.locks.title')} padded>
      <p className="muted small" style={{ marginTop: 0 }}>{t('porg.locks.sub')}</p>
      {!enabled ? (
        <p className="muted">{t('porg.denied')}</p>
      ) : list.isLoading ? (
        <SkeletonRows rows={3} cols={4} />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !current ? (
        <EmptyState title={t('porg.locks.empty.title')}>{t('porg.locks.empty.body')}</EmptyState>
      ) : (
        <>
          {items.length > 1 && (
            <div className="field" style={{ maxWidth: 360, marginBottom: 12 }}>
              <label htmlFor="porg-locks-parcours">{t('porg.locks.choose')}</label>
              <select id="porg-locks-parcours" className="input" value={current.id} onChange={(e) => setSel(e.target.value)}>
                {items.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </div>
          )}
          <LocksEditor key={current.id} parcours={current} orgId={orgId} />
        </>
      )}
    </Card>
  );
}
