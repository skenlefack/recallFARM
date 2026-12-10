import { useRef, useState, type FormEvent } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import { parcoursConsole, type AccountHit, type AttestationScope, type AttestationStatus, type ExpertAttestationView, type ExpertQuality } from '../../api/parcoursConsole';
import { Card, Dialog, EmptyState, ErrorState, FieldErrors, Pill, Seg, SkeletonRows, useToast } from '../../components/ui';
import { daysBetween, todayISO } from '../../lib/format';
import { newPaymentId } from '../../lib/payment';
import { t } from '../../lib/i18n';
import { useAuth } from '../auth';
import { usePageMeta } from '../hooks';
import { expertRights, maxExpiry, SOON_DAYS, tOr, validateAttest, type AttestErrors } from './logic';
import './i18n';

const STATUS_TONE: Record<AttestationStatus, 'ok' | 'warn' | 'crit' | 'neutral'> = { active: 'ok', expiree: 'warn', retiree: 'neutral' };
const shortId = (id: string) => id.slice(0, 8);
/** Motif du contrat (AccountHit.phone_masked) : tout autre texte est ignore plutot qu'affiche. */
const PHONE_MASKED = /^\+\d{1,3} [0-9•][ •]*•[ •]*\d{2}$/;
/** Empreinte courte (FNV-1a x2) : l'identifiant d'idempotence ne garde pas le contenu, justificatif compris. */
function fingerprint(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 16777619);
    b = Math.imul(b + text.charCodeAt(i), 2246822519);
  }
  return `${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}`;
}

function who(a: ExpertAttestationView): string {
  return a.user_name ?? t('pexp.unknown.person', { id: shortId(a.user_id) });
}

function StatusCell({ a }: { a: ExpertAttestationView }) {
  const left = daysBetween(todayISO(), a.expires_on);
  return (
    <>
      <Pill tone={STATUS_TONE[a.status] ?? 'neutral'}>{tOr(`pexp.status.${a.status}`, t('pexp.status.unknown'))}</Pill>
      {a.status === 'active' && left >= 0 && left <= SOON_DAYS && <span className="cell-sub">{t('pexp.expires.soon', { n: String(left) })}</span>}
    </>
  );
}

/* ------------------------------------------------------------ attester */

function AttestDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { me } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState(() => initialForm());
  const [errs, setErrs] = useState<AttestErrors>({});
  // Identifiant d'idempotence : le meme seulement pour rejouer EXACTEMENT le meme contenu (C1) ; neuf a la fermeture et a tout changement.
  const idRef = useRef<{ sig: string; id: string } | null>(null);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<AccountHit | null>(null);
  const search = useMutation({ mutationFn: (term: string) => parcoursConsole.searchAccounts(term) });
  const runSearch = () => {
    if (q.trim().length >= 3) search.mutate(q.trim());
  };
  const pick = (h: AccountHit) => {
    setPicked(h);
    set('user_id', h.id);
  };
  const set = <K extends keyof ReturnType<typeof initialForm>>(k: K, v: ReturnType<typeof initialForm>[K]) => setForm((f) => ({ ...f, [k]: v }));

  const m = useMutation({
    mutationFn: () => {
      const dto = {
        user_id: form.user_id.trim(),
        quality: form.quality,
        country: form.country.trim().toUpperCase(),
        scope: form.scope,
        ...(form.scope === 'organisation' ? { organisation_id: form.organisation_id.trim() } : {}),
        credential_ref: form.credential_ref.trim(),
        expires_on: form.expires_on,
        display_consent: form.display_consent,
      };
      const sig = fingerprint(JSON.stringify(dto));
      if (!idRef.current || idRef.current.sig !== sig) idRef.current = { sig, id: newPaymentId() };
      return parcoursConsole.attest({ id: idRef.current.id, ...dto });
    },
    onSuccess: () => {
      toast(t('pexp.new.done'));
      qc.invalidateQueries({ queryKey: ['parcours-attestations'] });
      reset();
      onClose();
    },
  });
  /** Remet tout a zero (justificatif compris) : rien ne survit a la fermeture (B1). */
  function reset() {
    setForm(initialForm());
    setPicked(null);
    setQ('');
    search.reset();
    setErrs({});
    idRef.current = null;
  }
  const ruleMsg = m.error instanceof ApiError && m.error.rule ? tOr(`pexp.rule.${m.error.rule}`, '') : '';
  const serverCode = m.error instanceof ApiError ? m.error.code : '';
  const selfRule = serverCode === 'PARC-AUTO-ATTRIBUTION' || (m.error instanceof ApiError && m.error.rule === 'PARC-AUTO-ATTRIBUTION');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const found = validateAttest(form, me?.id, todayISO());
    setErrs(found);
    if (Object.keys(found).length === 0) m.mutate();
  };
  const close = () => {
    m.reset();
    reset();
    onClose();
  };
  const err = (k: keyof AttestErrors) => (errs[k] ? t(errs[k] as string) : undefined);
  const fieldProps = (k: keyof AttestErrors, helpId?: string) => ({ 'aria-invalid': !!errs[k], 'aria-describedby': [errs[k] ? `pexp-${k}-err` : '', helpId ?? ''].filter(Boolean).join(' ') || undefined });
  const FieldErr = ({ k }: { k: keyof AttestErrors }) => (err(k) ? <span id={`pexp-${k}-err`} className="field-err">{err(k)}</span> : null);

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t('pexp.new.title')}
      description={t('pexp.new.desc')}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={close}>
            {t('pexp.new.cancel')}
          </button>
          <button type="submit" form="pexp-form" className="btn btn-primary" disabled={m.isPending}>
            {m.isPending ? t('pexp.new.sending') : t('pexp.new.submit')}
          </button>
        </>
      }
    >
      <form id="pexp-form" className="stack" onSubmit={submit} noValidate autoComplete="off">
        <div className="field">
          <label htmlFor="pexp-user">{t('pexp.new.person')}</label>
          <span className="row" style={{ flexWrap: 'nowrap', gap: 8 }}>
            <input
              id="pexp-user"
              className="input"
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  runSearch();
                }
              }}
              {...fieldProps('user_id', 'pexp-user-help')}
              data-autofocus
            />
            <button type="button" className="btn btn-ghost" onClick={runSearch} disabled={search.isPending || q.trim().length < 3}>
              {search.isPending ? t('pexp.new.searching') : t('pexp.new.search')}
            </button>
          </span>
          <span id="pexp-user-help" className="cell-sub">{t('pexp.new.person.help')}</span>
          <FieldErr k="user_id" />
          {search.isError && <FieldErrors error={search.error} />}
          {search.data && (
            <fieldset className="stack" style={{ border: 0, padding: 0, margin: '8px 0 0', gap: 6 }}>
              <legend className="sr-only">{t('pexp.new.hits')}</legend>
              {search.data.data.length === 0 && <span className="muted" role="status">{t('pexp.new.nohits')}</span>}
              {search.data.data.map((h) => (
                <label key={h.id} className="method">
                  <input type="radio" name="pexp-hit" checked={picked?.id === h.id} onChange={() => pick(h)} />
                  <span>
                    {h.display_name}
                    <span className="cell-sub">{[h.country, h.phone_masked && PHONE_MASKED.test(h.phone_masked) ? h.phone_masked : null, h.has_attestation ? t('pexp.new.hit.has') : null].filter(Boolean).join(' · ')}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {picked && <span className="small" role="status">{t('pexp.new.picked', { name: picked.display_name })}</span>}
        </div>
        <div className="field">
          <label htmlFor="pexp-quality">{t('pexp.new.quality')}</label>
          <select id="pexp-quality" className="input" value={form.quality} onChange={(e) => set('quality', e.target.value as ExpertQuality)}>
            <option value="veterinaire">{t('pexp.quality.veterinaire')}</option>
            <option value="zootechnicien">{t('pexp.quality.zootechnicien')}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="pexp-country">{t('pexp.new.country')}</label>
          <input id="pexp-country" className="input mono" maxLength={2} value={form.country} onChange={(e) => set('country', e.target.value.toUpperCase())} {...fieldProps('country')} style={{ width: 90 }} />
          <FieldErr k="country" />
        </div>
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0, gap: 8 }}>
          <legend style={{ fontSize: 13, color: 'var(--text-2)', fontWeight: 500, marginBottom: 6 }}>{t('pexp.new.scope')}</legend>
          {(['plateforme', 'organisation'] as AttestationScope[]).map((s) => (
            <label key={s} className="method">
              <input type="radio" name="pexp-scope" value={s} checked={form.scope === s} onChange={() => set('scope', s)} />
              <span>{t(`pexp.scope.${s}`)}</span>
            </label>
          ))}
          <span className="cell-sub">{t('pexp.new.scope.help')}</span>
        </fieldset>
        {form.scope === 'organisation' && (
          <div className="field">
            <label htmlFor="pexp-org">{t('pexp.new.org')}</label>
            <input id="pexp-org" className="input mono" value={form.organisation_id} onChange={(e) => set('organisation_id', e.target.value)} {...fieldProps('organisation_id')} />
            <FieldErr k="organisation_id" />
          </div>
        )}
        <div className="field">
          <label htmlFor="pexp-cred">{t('pexp.new.credential')}</label>
          {/* Masque par CSS (pas type=password : le gestionnaire de mots de passe ne doit pas l'enregistrer), jamais reaffiche (D-17 P-12). */}
          <input id="pexp-cred" className="input mono cred-mask" type="text" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} data-1p-ignore="true" data-lpignore="true" data-form-type="other" style={{ WebkitTextSecurity: 'disc' } as React.CSSProperties} value={form.credential_ref} onChange={(e) => set('credential_ref', e.target.value)} {...fieldProps('credential_ref', 'pexp-cred-help')} />
          <span id="pexp-cred-help" className="cell-sub">{t('pexp.new.credential.help')}</span>
          <FieldErr k="credential_ref" />
        </div>
        <div className="field">
          <label htmlFor="pexp-exp">{t('pexp.new.expires')}</label>
          <input id="pexp-exp" className="input mono" type="date" max={maxExpiry(todayISO())} value={form.expires_on} onChange={(e) => set('expires_on', e.target.value)} {...fieldProps('expires_on', 'pexp-exp-help')} style={{ width: 180 }} />
          <span id="pexp-exp-help" className="cell-sub">{t('pexp.new.expires.help')}</span>
          <FieldErr k="expires_on" />
        </div>
        <label className="method" style={{ alignItems: 'flex-start' }}>
          <input type="checkbox" checked={form.display_consent} onChange={(e) => set('display_consent', e.target.checked)} style={{ marginTop: 3 }} />
          <span>
            {t('pexp.new.consent')}
            <span className="cell-sub" style={{ fontWeight: 400 }}>{t('pexp.new.consent.help')}</span>
          </span>
        </label>
        {selfRule ? <p className="form-error" role="alert">{t('pexp.err.self')}</p> : ruleMsg ? <p className="form-error" role="alert">{ruleMsg}</p> : <FieldErrors error={m.error} />}
      </form>
    </Dialog>
  );
}

function initialForm() {
  return {
    user_id: '',
    quality: 'veterinaire' as ExpertQuality,
    country: '',
    scope: 'plateforme' as AttestationScope,
    organisation_id: '',
    credential_ref: '',
    expires_on: maxExpiry(todayISO()),
    display_consent: false,
  };
}

/* -------------------------------------------------------------- retirer */

function RevokeDialog({ target, onClose }: { target: ExpertAttestationView | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [fraud, setFraud] = useState(false);
  const [touched, setTouched] = useState(false);
  const bad = reason.trim().length < 10;
  const preview = useQuery({ queryKey: ['parcours-revoke-preview', target?.id, fraud], queryFn: () => parcoursConsole.revokePreview(target!.id, fraud), enabled: !!target, retry: false });
  const m = useMutation({
    mutationFn: () => parcoursConsole.revoke(target!.id, { reason: reason.trim(), fraud }),
    onSuccess: () => {
      toast(t('pexp.revoke.done'));
      qc.invalidateQueries({ queryKey: ['parcours-attestations'] });
      done();
    },
  });
  const done = () => {
    m.reset();
    setReason('');
    setFraud(false);
    setTouched(false);
    onClose();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!bad) m.mutate();
  };
  return (
    <Dialog
      open={!!target}
      onClose={done}
      title={target ? t('pexp.revoke.title', { who: who(target) }) : ''}
      size="sm"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={done}>
            {t('pexp.revoke.cancel')}
          </button>
          <button type="submit" form="pexp-revoke" className="btn btn-danger" disabled={m.isPending}>
            {m.isPending ? t('pexp.revoke.sending') : t('pexp.revoke.submit')}
          </button>
        </>
      }
    >
      <form id="pexp-revoke" className="stack" onSubmit={submit} noValidate>
        <div role="note" className="notice" aria-live="polite">
          <b>{t('pexp.revoke.effects')}</b>
          <p style={{ margin: '4px 0 0' }}>{fraud ? t('pexp.revoke.effects.fraud') : t('pexp.revoke.effects.plain')}</p>
          {preview.isLoading && <p className="muted small" style={{ margin: '4px 0 0' }}>{t('pexp.revoke.preview.loading')}</p>}
          {preview.isError && <p className="muted small" style={{ margin: '4px 0 0' }}>{t('pexp.revoke.preview.error')}</p>}
          {preview.data && (
            <p className="small" style={{ margin: '4px 0 0' }}>
              {preview.data.versions_suspended === 0
                ? t('pexp.revoke.preview.none')
                : preview.data.versions_suspended === 1
                  ? t('pexp.revoke.preview.fraud.one')
                  : t('pexp.revoke.preview.fraud.many', { n: String(preview.data.versions_suspended) })}
              {preview.data.versions.length > 0 && ` (${preview.data.versions.map((v) => (v.title ? `${v.title} ${v.stamp}` : v.stamp)).join(', ')})`}
              {preview.data.enrollments_affected > 0 && ` ${t('pexp.revoke.preview.farms', { lots: String(preview.data.enrollments_affected), farms: String(preview.data.farms_affected) })}`}
            </p>
          )}
        </div>
        <div className="field">
          <label htmlFor="pexp-reason">{t('pexp.revoke.reason')}</label>
          <textarea id="pexp-reason" className="input" rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={touched && bad} aria-describedby={touched && bad ? 'pexp-reason-err' : 'pexp-reason-help'} data-autofocus />
          <span id="pexp-reason-help" className="cell-sub">{t('pexp.revoke.reason.help')}</span>
          {touched && bad && <span id="pexp-reason-err" className="field-err">{t('pexp.err.reason')}</span>}
        </div>
        <label className="method">
          <input type="checkbox" checked={fraud} onChange={(e) => setFraud(e.target.checked)} />
          <span>{t('pexp.revoke.fraud')}</span>
        </label>
        <FieldErrors error={m.error} />
      </form>
    </Dialog>
  );
}

/* ----------------------------------------------------------------- page */

export default function Experts() {
  usePageMeta(t('pexp.title'), t('pexp.subtitle'));
  const { me, isLoading } = useAuth();
  const rights = expertRights(me);
  const [status, setStatus] = useState<AttestationStatus | 'all'>('all');
  const [attesting, setAttesting] = useState(false);
  const [revoking, setRevoking] = useState<ExpertAttestationView | null>(null);

  const q = useInfiniteQuery({
    queryKey: ['parcours-attestations', status],
    queryFn: ({ pageParam }) => parcoursConsole.attestations({ status: status === 'all' ? undefined : status, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (p) => p.next_cursor,
    enabled: rights.read,
  });

  if (isLoading) return <SkeletonRows rows={4} cols={5} />;
  if (!rights.read) return <EmptyState title={t('pexp.denied.title')}>{t('pexp.denied.body')}</EmptyState>;

  const rows = q.data?.pages.flatMap((p) => p.data) ?? [];
  const soon = rows.filter((a) => a.status === 'active' && daysBetween(todayISO(), a.expires_on) <= SOON_DAYS && daysBetween(todayISO(), a.expires_on) >= 0).length;
  const active = rows.filter((a) => a.status === 'active').length;

  return (
    <>
      <div className="toolbar">
        <span className="muted" role="status">
          {q.data ? (rows.length === 1 ? t('pexp.count.one') : t('pexp.count.many', { n: String(rows.length) })) : ''}
          {q.data && status === 'all' && active > 0 && ` · ${tOr(`pexp.status.active`, '')} ${active}`}
          {soon > 0 && ` · ${soon === 1 ? t('pexp.soon.one', { d: String(SOON_DAYS) }) : t('pexp.soon.many', { n: String(soon), d: String(SOON_DAYS) })}`}
        </span>
        <Seg<AttestationStatus | 'all'>
          label={t('pexp.filter.label')}
          value={status}
          onChange={setStatus}
          options={[
            { value: 'all', label: t('pexp.filter.all') },
            { value: 'active', label: t('pexp.status.active') },
            { value: 'expiree', label: t('pexp.status.expiree') },
            { value: 'retiree', label: t('pexp.status.retiree') },
          ]}
        />
        {rights.write && (
          <button type="button" className="btn btn-primary" onClick={() => setAttesting(true)}>
            {t('pexp.attest')}
          </button>
        )}
      </div>
      <Card id="attestations" title={t('pexp.caption')} padded>
        {q.isLoading ? (
          <SkeletonRows rows={4} cols={6} />
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title={t('pexp.empty.title')} action={rights.write ? <button type="button" className="btn btn-primary" onClick={() => setAttesting(true)}>{t('pexp.attest')}</button> : undefined}>
            {status === 'all' ? t('pexp.empty.body') : t('pexp.empty.filtered')}
          </EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="table table-stack">
              <caption className="sr-only">{t('pexp.caption')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('pexp.col.expert')}</th>
                  <th scope="col">{t('pexp.col.country')}</th>
                  <th scope="col">{t('pexp.col.scope')}</th>
                  <th scope="col">{t('pexp.col.by')}</th>
                  <th scope="col">{t('pexp.col.expires')}</th>
                  <th scope="col">{t('pexp.col.status')}</th>
                  <th scope="col">
                    <span className="sr-only">{t('pexp.col.actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => (
                  <tr key={a.id}>
                    <td>
                      {who(a)}
                      <span className="cell-sub">{tOr(`pexp.quality.${a.quality}`, a.quality)}</span>
                    </td>
                    <td className="mono">{a.country}</td>
                    <td>
                      {a.scope === 'organisation' ? (a.organisation_name ?? t('pexp.unknown.org', { id: shortId(a.organisation_id ?? '') })) : t('pexp.scope.plateforme')}
                    </td>
                    <td>
                      {t('pexp.by', { who: a.verified_by_name ?? shortId(a.verified_by), date: a.verified_at.slice(0, 10) })}
                    </td>
                    <td className="mono">{a.expires_on}</td>
                    <td>
                      <StatusCell a={a} />
                      {a.status === 'retiree' && a.revoked_reason && <span className="cell-sub">{t('pexp.revoked.line', { reason: a.revoked_reason })}</span>}
                    </td>
                    <td className="right">
                      {rights.write && a.status === 'active' && (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRevoking(a)} aria-label={t('pexp.revoke.aria', { who: who(a) })}>
                          {t('pexp.revoke')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {q.hasNextPage && (
          <div className="row" style={{ marginTop: 12 }}>
            <button type="button" className="btn btn-ghost" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>
              {t('pexp.more')}
            </button>
          </div>
        )}
      </Card>
      <AttestDialog open={attesting} onClose={() => setAttesting(false)} />
      <RevokeDialog target={revoking} onClose={() => setRevoking(null)} />
    </>
  );
}
