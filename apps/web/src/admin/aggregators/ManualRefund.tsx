import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import { api } from '../../api/endpoints';
import type { AdminPayment } from '../../api/types';
import { Dialog, useToast } from '../../components/ui';
import { money } from '../../lib/format';
import { t } from '../../lib/i18n';
import { ActionError, aggregatorError } from './common';
import KeepSubscription, { NO_KEEP, keepFields, keepProblem, type KeepState } from './KeepSubscription';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Erreurs de saisie du remboursement manuel (bornes du fragment : motif 3-300, reference 3-100, date AAAA-MM-JJ). */
export function manualRefundProblems(v: { reason: string; ref: string; date: string }, today = localToday()) {
  return { reason: v.reason.trim().length < 3, ref: v.ref.trim().length < 3, date: !DATE_RE.test(v.date), future: DATE_RE.test(v.date) && v.date > today };
}

/** 409 PAY-REFUND-REF-USED : la reference est deja enregistree sur un AUTRE paiement (details.field = external_ref). */
export const isRefUsed = (e: unknown): e is ApiError => e instanceof ApiError && e.status === 409 && e.rule === 'PAY-REFUND-REF-USED';

/** Date du jour AAAA-MM-JJ de l'appareil (borne haute du champ date). */
export function localToday(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/**
 * « Remboursement manuel » : enregistre un remboursement deja fait dans la console de l'agregateur
 * (POST /admin/payments/{id}/manual-refund, platform_admin, idempotent par reference).
 */
export default function ManualRefund({ payment, onClose, onDone }: { payment: AdminPayment | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const sent = useRef(false);
  const [reason, setReason] = useState('');
  const [ref, setRef] = useState('');
  const [date, setDate] = useState('');
  const [touched, setTouched] = useState(false);
  const [keep, setKeep] = useState<KeepState>(NO_KEEP);
  useEffect(() => {
    if (payment) {
      setKeep(NO_KEEP);
      setReason('');
      setRef('');
      setDate('');
      setTouched(false);
      sent.current = false;
    }
  }, [payment]);
  const m = useMutation({
    mutationFn: () => api.adminManualRefund(payment!.id, { reason: reason.trim(), external_ref: ref.trim(), refunded_on: date, ...keepFields(keep) }),
    onSuccess: () => {
      toast(t('padm.manual.done'));
      onDone();
    },
    onError: (e) => {
      sent.current = false;
      // reference deja prise par un autre paiement : l'erreur reste sous le champ, la fiche reste ouverte pour la corriger
      if (isRefUsed(e)) return;
      // le paiement a change cote serveur (deja rembourse, autre statut) : on le dit, la fiche se ferme et la liste est rechargee
      if (e instanceof ApiError && (e.status === 409 || e.rule === 'PAY-REFUND-STATUS')) {
        toast(aggregatorError(e), 'err');
        qc.invalidateQueries({ queryKey: ['admin-payments'] });
        onDone();
      }
    },
  });
  const today = localToday();
  const bad = manualRefundProblems({ reason, ref, date }, today);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (bad.reason || bad.ref || bad.date || bad.future || keepProblem(keep)) {
      // le focus va au premier champ en erreur, dans l'ordre de la fenetre
      const first = bad.ref ? 'manual-ref' : bad.date || bad.future ? 'manual-date' : bad.reason ? 'manual-reason' : 'manual-keep-reason';
      document.getElementById(first)?.focus();
      return;
    }
    if (m.isPending || sent.current) return;
    sent.current = true; // un double clic ne part qu'une fois, avant meme le rendu suivant
    m.mutate();
  };
  // refus du serveur par champ : son texte est rattache au champ concerne, jamais le nom technique
  const refUsed = isRefUsed(m.error);
  const srv = m.error instanceof ApiError ? m.error.fields : undefined;
  const refErr = refUsed ? t('padm.manual.ref.used') : srv?.external_ref;
  const refInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (refUsed) refInput.current?.focus();
  }, [refUsed]);
  const close = () => {
    m.reset();
    onClose();
  };
  return (
    <Dialog
      open={!!payment}
      onClose={close}
      size="sm"
      title={t('padm.manual.title')}
      description={payment ? t('padm.manual.body', { amount: payment.amount ? money(payment.amount.amount_minor, payment.amount.currency) : '—' }) : undefined}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={close}>
            {t('padm.manual.cancel')}
          </button>
          <button type="submit" form="manual-refund-form" className="btn btn-danger" disabled={m.isPending} aria-busy={m.isPending}>
            {m.isPending ? t('padm.manual.busy') : t('padm.manual.confirm')}
          </button>
        </>
      }
    >
      <form id="manual-refund-form" className="stack" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="manual-ref">{t('padm.manual.ref')}</label>
          <input
            id="manual-ref"
            ref={refInput}
            className="input mono"
            maxLength={100}
            value={ref}
            onChange={(e) => {
              setRef(e.target.value);
              if (refUsed) m.reset(); // une autre reference : l'ancienne erreur ne vaut plus
            }}
            aria-invalid={(touched && bad.ref) || !!refErr}
            aria-describedby="manual-ref-help"
            data-autofocus
          />
          <span id="manual-ref-help" className={(touched && bad.ref) || refErr ? 'field-err' : 'muted small'}>
            {touched && bad.ref ? t('padm.manual.bad.ref') : (refErr ?? t('padm.manual.ref.help'))}
          </span>
        </div>
        <div className="field">
          <label htmlFor="manual-date">{t('padm.manual.date')}</label>
          <input id="manual-date" className="input" type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} aria-invalid={(touched && (bad.date || bad.future)) || !!srv?.refunded_on} aria-describedby="manual-date-help" />
          <span id="manual-date-help" className={(touched && (bad.date || bad.future)) || srv?.refunded_on ? 'field-err' : 'muted small'}>
            {touched && bad.date ? t('padm.manual.bad.date') : touched && bad.future ? t('padm.manual.bad.future') : (srv?.refunded_on ?? t('padm.manual.date.help'))}
          </span>
        </div>
        <div className="field">
          <label htmlFor="manual-reason">{t('padm.manual.reason')}</label>
          <textarea id="manual-reason" className="input" rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={(touched && bad.reason) || !!srv?.reason} aria-describedby="manual-reason-help" />
          <span id="manual-reason-help" className={(touched && bad.reason) || srv?.reason ? 'field-err' : 'muted small'}>
            {touched && bad.reason ? t('padm.manual.bad.reason') : (srv?.reason ?? t('padm.manual.reason.help'))}
          </span>
        </div>
        <KeepSubscription idPrefix="manual" value={keep} onChange={setKeep} showError={touched} serverError={srv?.keep_reason} />
        <ActionError error={refUsed ? null : m.error} hideFields />
      </form>
    </Dialog>
  );
}
