import { useRef, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { aggApi, type Aggregator, type SecretStatus } from '../../api/aggregators';
import { Card, Dialog, EmptyState, Pill, useToast } from '../../components/ui';
import { dateTime } from '../../lib/format';
import { t } from '../../lib/i18n';
import { ActionError, actorText, humanize, norm, tOr } from './common';

function SecretDialog({ code, secret, draft, onClose }: { code: string; secret: SecretStatus | null; draft: number | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  // Champ NON controle : React ne recopie pas la valeur dans l'attribut `value` du DOM. Elle n'existe que dans le champ,
  // lue a l'envoi puis videe ; seul un booleen « vide » est garde en etat. Jamais dans un etat, un cache ou une mutation.
  const field = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [empty, setEmpty] = useState(false);
  const close = () => {
    if (field.current) field.current.value = '';
    setError(null);
    setEmpty(false);
    onClose();
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || !secret || draft == null) return;
    const sent = field.current?.value ?? '';
    if (!sent) {
      setEmpty(true);
      return;
    }
    setEmpty(false);
    if (field.current) field.current.value = '';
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
          <input id="agg-secret-value" className="input mono" type="password" autoComplete="new-password" spellCheck={false} ref={field} onChange={() => empty && setEmpty(false)} aria-invalid={empty} aria-describedby="agg-secret-help" data-autofocus />
          <span id="agg-secret-help" className={empty ? 'field-err' : 'muted small'}>
            {empty ? t('agg.secret.empty') : t('agg.secret.value.help')}
          </span>
        </div>
        <ActionError error={error} />
      </form>
    </Dialog>
  );
}

/** Import unique depuis l'environnement du serveur : confirmation, puis seuls les noms importes sont affiches. */
function ImportDialog({ code, names, draft, open, onClose }: { code: string; names: string[]; draft: number | null; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [imported, setImported] = useState<string[] | null>(null);
  const run = useMutation({
    mutationFn: () => aggApi.importEnv(code, { version: draft!, names }),
    onSuccess: () => {
      setImported(names);
      qc.invalidateQueries({ queryKey: ['admin-aggregator', code] });
      qc.invalidateQueries({ queryKey: ['admin-aggregators'] });
    },
  });
  const close = () => {
    run.reset();
    setImported(null);
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      size="sm"
      title={t('agg.import.title')}
      description={imported ? undefined : t('agg.import.body', { n: String(draft ?? '') })}
      footer={
        imported ? (
          <button type="button" className="btn btn-primary" onClick={close}>
            {t('agg.version.close')}
          </button>
        ) : (
          <>
            <button type="button" className="btn btn-ghost" onClick={close}>
              {t('agg.cancel')}
            </button>
            <button type="button" className="btn btn-primary" disabled={run.isPending || draft == null} aria-busy={run.isPending} onClick={() => run.mutate()}>
              {run.isPending ? t('agg.busy') : t('agg.import.confirm')}
            </button>
          </>
        )
      }
    >
      <div className="stack">
        {imported ? (
          <p role="status">{t('agg.import.done', { names: imported.join(', ') })}</p>
        ) : (
          <ul style={{ margin: 0, paddingLeft: 16 }}>
            {names.map((n) => (
              <li key={n} className="mono">
                {n}
              </li>
            ))}
          </ul>
        )}
        <ActionError error={run.error} />
      </div>
    </Dialog>
  );
}

/** Etat des secrets : jamais leur valeur. Ecriture seule, rattachee au brouillon ouvert. */
export default function SecretsCard({ agg, draft, canWrite }: { agg: Aggregator; draft: number | null; canWrite: boolean }) {
  const [editing, setEditing] = useState<SecretStatus | null>(null);
  const [importing, setImporting] = useState(false);
  const fromEnv = agg.secrets.filter((x) => x.source === 'env' && x.defined).map((x) => x.name);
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
                <strong>{tOr(`agg.secret.name.${s.name}`, humanize(s.name))}</strong>{norm(tOr(`agg.secret.name.${s.name}`, humanize(s.name))) !== norm(s.name) && <span className="muted small mono"> ({s.name})</span>}{' '}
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
                    {dateTime(s.set_at)} · {t('agg.journal.by', { actor: actorText(s.set_by) })}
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
      {canWrite && fromEnv.length > 0 && (
        <p>
          <button type="button" className="btn btn-ghost btn-sm" disabled={draft == null} onClick={() => setImporting(true)}>
            {t('agg.import.button')}
          </button>
        </p>
      )}
      {canWrite && draft == null && agg.secrets.length > 0 && <p className="muted small">{t('agg.secret.nodraft')}</p>}
      <ImportDialog code={agg.code} names={fromEnv} draft={draft} open={importing} onClose={() => setImporting(false)} />
      <SecretDialog code={agg.code} secret={editing} draft={draft} onClose={() => setEditing(null)} />
    </Card>
  );
}
