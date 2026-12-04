import { useEffect, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api } from '../../api/endpoints';
import type { AdminPayment } from '../../api/types';
import { Dialog, useToast } from '../../components/ui';
import { money } from '../../lib/format';
import { t } from '../../lib/i18n';
import { ActionError } from './common';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Erreurs de saisie du remboursement manuel (bornes du fragment : motif 3-300, reference 3-100, date AAAA-MM-JJ). */
export function manualRefundProblems(v: { reason: string; ref: string; date: string }) {
  return { reason: v.reason.trim().length < 3, ref: v.ref.trim().length < 3, date: !DATE_RE.test(v.date) };
}

/**
 * « Remboursement manuel » : enregistre un remboursement deja fait dans la console de l'agregateur
 * (POST /admin/payments/{id}/manual-refund, platform_admin, idempotent par reference).
 */
export default function ManualRefund({ payment, onClose, onDone }: { payment: AdminPayment | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [ref, setRef] = useState('');
  const [date, setDate] = useState('');
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (payment) {
      setReason('');
      setRef('');
      setDate('');
      setTouched(false);
    }
  }, [payment]);
  const m = useMutation({
    mutationFn: () => api.adminManualRefund(payment!.id, { reason: reason.trim(), external_ref: ref.trim(), refunded_on: date }),
    onSuccess: () => {
      toast(t('padm.manual.done'));
      onDone();
    },
  });
  const bad = manualRefundProblems({ reason, ref, date });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (bad.reason || bad.ref || bad.date || m.isPending) return;
    m.mutate();
  };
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
          <input id="manual-ref" className="input mono" maxLength={100} value={ref} onChange={(e) => setRef(e.target.value)} aria-invalid={touched && bad.ref} aria-describedby="manual-ref-help" data-autofocus />
          <span id="manual-ref-help" className={touched && bad.ref ? 'field-err' : 'muted small'}>
            {touched && bad.ref ? t('padm.manual.bad.ref') : t('padm.manual.ref.help')}
          </span>
        </div>
        <div className="field">
          <label htmlFor="manual-date">{t('padm.manual.date')}</label>
          <input id="manual-date" className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-invalid={touched && bad.date} aria-describedby="manual-date-help" />
          <span id="manual-date-help" className={touched && bad.date ? 'field-err' : 'muted small'}>
            {touched && bad.date ? t('padm.manual.bad.date') : t('padm.manual.date.help')}
          </span>
        </div>
        <div className="field">
          <label htmlFor="manual-reason">{t('padm.manual.reason')}</label>
          <textarea id="manual-reason" className="input" rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={touched && bad.reason} aria-describedby="manual-reason-help" />
          <span id="manual-reason-help" className={touched && bad.reason ? 'field-err' : 'muted small'}>
            {touched && bad.reason ? t('padm.manual.bad.reason') : t('padm.manual.reason.help')}
          </span>
        </div>
        <ActionError error={m.error} />
      </form>
    </Dialog>
  );
}
