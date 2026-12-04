import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { aggApi, type Aggregator, type SecretStatus } from '../../api/aggregators';
import { Card, Dialog, EmptyState, Pill, useToast } from '../../components/ui';
import { dateTime } from '../../lib/format';
import { t } from '../../lib/i18n';
import { ActionError, shortId } from './common';

function SecretDialog({ code, secret, draft, onClose }: { code: string; secret: SecretStatus | null; draft: number | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  // La valeur vit dans ce champ seulement : videe des l'envoi, jamais copiee dans un etat, un cache ou une mutation.
  const [value, setValue] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [empty, setEmpty] = useState(false);
  const close = () => {
    setValue('');
    setError(null);
    setEmpty(false);
    onClose();
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || !secret || draft == null) return;
    if (!value) {
      setEmpty(true);
      return;
    }
    const sent = value;
    setValue('');
    setPending(true);
    setError(null);
    try {
      await aggApi.setSecret(code, secret.name, { version: draft, value: sent });
      toast(t('agg.secret.done', { name: secret.name }));
      qc.invalidateQueries({ queryKey: ['admin-aggregator', code] });
      qc.invalidateQueries({ queryKey: ['admin-aggregators'] });
      close();
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog
      open={!!secret}
      onClose={close}
      size="sm"
      title={secret ? t('agg.secret.title', { name: secret.name }) : ''}
      description={draft != null ? t('agg.secret.target', { n: String(draft) }) : undefined}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={close}>
            {t('agg.cancel')}
          </button>
          <button type="submit" form="agg-secret-form" className="btn btn-primary" disabled={pending} aria-busy={pending}>
            {pending ? t('agg.busy') : t('agg.secret.send')}
          </button>
        </>
      }
    >
      <form id="agg-secret-form" className="stack" onSubmit={submit} noValidate autoComplete="off">
        <div className="field">
          <label htmlFor="agg-secret-value">{t('agg.secret.value')}</label>
          <input id="agg-secret-value" className="input mono" type="password" autoComplete="new-password" spellCheck={false} value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={empty} aria-describedby="agg-secret-help" data-autofocus />
          <span id="agg-secret-help" className={empty ? 'field-err' : 'muted small'}>
            {empty ? t('agg.secret.empty') : t('agg.secret.value.help')}
          </span>
        </div>
        <ActionError error={error} />
      </form>
    </Dialog>
  );
}

/** Etat des secrets : jamais leur valeur. Ecriture seule, rattachee au brouillon ouvert. */
export default function SecretsCard({ agg, draft, canWrite }: { agg: Aggregator; draft: number | null; canWrite: boolean }) {
  const [editing, setEditing] = useState<SecretStatus | null>(null);
  return (
    <Card id="agg-secrets" title={t('agg.card.secrets')} padded>
      <p className="muted small">{t('agg.secrets.help')}</p>
      {agg.secrets.length === 0 ? (
        <EmptyState title={t('agg.secrets.empty')} />
      ) : (
        <ul className="list-rows" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {agg.secrets.map((s) => (
            <li key={s.name}>
              <span>
                <strong className="mono">{s.name}</strong>{' '}
                <Pill tone={s.defined ? 'ok' : s.required ? 'warn' : 'neutral'}>{t(s.defined ? 'agg.secret.defined' : 'agg.secret.missing')}</Pill>
                {s.required && <span className="cell-sub">{t('agg.secret.required')}</span>}
                <span className="cell-sub">
                  {t(`agg.secret.source.${s.source}`)}
                  {s.generation != null && ` · ${t('agg.secret.generation', { n: String(s.generation) })}`}
                  {s.hint && ` · ${t('agg.secret.hint', { hint: s.hint })}`}
                </span>
                {s.pending_generation != null && <span className="cell-sub">{t('agg.secret.pending', { n: String(s.pending_generation) })}</span>}
                {s.set_at && (
                  <span className="cell-sub">
                    {dateTime(s.set_at)} · {t('agg.journal.by', { actor: shortId(s.set_by) })}
                  </span>
                )}
              </span>
              {canWrite && (
                <button type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: 'center', flexShrink: 0, whiteSpace: 'nowrap' }} disabled={draft == null} onClick={() => setEditing(s)} aria-label={t(s.defined ? 'agg.secret.replace.label' : 'agg.secret.set.label', { name: s.name })}>
                  {t(s.defined ? 'agg.secret.replace' : 'agg.secret.set')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canWrite && draft == null && agg.secrets.length > 0 && <p className="muted small">{t('agg.secret.nodraft')}</p>}
      <SecretDialog code={agg.code} secret={editing} draft={draft} onClose={() => setEditing(null)} />
    </Card>
  );
}
