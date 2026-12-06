import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../../api/endpoints';
import { parseIdentifier } from '../../lib/identifier';
import { rateLimit } from '../../lib/rateLimit';
import { useCountdown } from '../../lib/useCountdown';
import { useDocumentTitle } from '../../pages/public/SiteChrome';
import { tl, waitText } from '../loginI18n';
import { AuthShell } from './AuthShell';

/** « Mot de passe oublie » : meme message dans tous les cas (aucune indication sur l'existence du compte ou de l'adresse). */
export default function ForgotPassword() {
  useDocumentTitle(tl('forgot.title'));
  const [identifier, setIdentifier] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [sent, setSent] = useState(false);
  const [devLink, setDevLink] = useState<string | null>(null);
  const [wait, startWait] = useCountdown();

  const forgot = useMutation({
    mutationFn: (id: string) => api.forgotPassword(id),
    onSuccess: (r) => {
      setSent(true);
      setDevLink(r.dev_link ?? null);
      startWait(r.retry_after_s);
    },
    onError: (e) => {
      const r = rateLimit(e);
      if (r) startWait(r.seconds);
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (wait > 0) return;
    const id = parseIdentifier(identifier);
    if (!id) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    forgot.mutate(id.value);
  }

  const rl = rateLimit(forgot.error);
  const err = invalid ? tl('login.identifier.invalid') : rl ? tl('forgot.error.rate', { d: waitText(wait > 0 ? wait : rl.seconds) }) : forgot.error ? tl('forgot.error.generic') : null;

  return (
    <AuthShell heading={tl('forgot.heading')}>
      <form onSubmit={submit} noValidate className="stack">
        <p className="muted" id="forgot-intro">
          {tl('forgot.intro')}
        </p>
        <div className="field">
          <label htmlFor="forgot-id">{tl('login.identifier.label')}</label>
          <input
            id="forgot-id"
            className="input input-lg"
            type="text"
            inputMode="email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="+237 6 90 00 00 02"
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            aria-invalid={invalid}
            aria-describedby={invalid ? 'forgot-intro forgot-err' : 'forgot-intro'}
            autoFocus
          />
        </div>
        {err && (
          <p id="forgot-err" className="form-error" role="alert">
            {err}
          </p>
        )}
        <p role="status" className={sent ? 'notice notice-ok' : 'sr-only'}>
          {sent ? tl('forgot.sent') : ''}
        </p>
        {sent && wait > 0 && <p className="muted small">{tl('forgot.again.in', { d: waitText(wait) })}</p>}
        {devLink && (
          <p className="notice notice-info">
            {tl('forgot.dev')} <a href={devLink}>{devLink}</a>
          </p>
        )}
        <button type="submit" className="btn btn-primary btn-lg" disabled={forgot.isPending || wait > 0}>
          {forgot.isPending ? tl('forgot.sending') : wait > 0 ? tl('forgot.submit.in', { d: waitText(wait) }) : tl('forgot.submit')}
        </button>
        <Link to="/admin/login" className="link-btn">
          {tl('forgot.back')}
        </Link>
      </form>
    </AuthShell>
  );
}
