import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import '../../styles/admin.css';
import { ApiError } from '../../api/client';
import { api } from '../../api/endpoints';
import { AuthShell, PasswordToggle } from '../../admin/pages/AuthShell';
import { tl, waitText, type LoginKey } from '../../admin/loginI18n';
import { forgetFragmentToken, takeFragmentToken } from '../../lib/fragmentToken';
import { checkPasswordLength } from '../../lib/passwordPolicy';
import { rateLimit } from '../../lib/rateLimit';
import { useCountdown } from '../../lib/useCountdown';
import { useDocumentTitle } from './SiteChrome';

const REASONS = ['too_short', 'too_long', 'too_common', 'contains_identifier'] as const;

/**
 * Page du lien de reinitialisation (`/compte/nouveau-mot-de-passe#t=<jeton>`), ouverte depuis l'e-mail ou depuis la commande
 * d'exploitation. Le jeton est lu dans le fragment (jamais en query), efface de la barre d'adresse des la lecture, puis
 * poste a l'API dans le corps de la requete. Aucun autre usage : ni journal, ni stockage, ni lien sortant.
 */
export default function ResetPassword() {
  useDocumentTitle(tl('reset.title'));
  const navigate = useNavigate();
  const [token] = useState(() => takeFragmentToken());
  const [linkDead, setLinkDead] = useState(false);
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [shown, setShown] = useState(false);
  const [localErr, setLocalErr] = useState<LoginKey | null>(null);
  const [wait, startWait] = useCountdown();
  const pwRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => forgetFragmentToken(), []);

  const reset = useMutation({
    mutationFn: (v: { token: string; password: string }) => api.resetPassword(v.token, v.password),
    onSuccess: () => {
      forgetFragmentToken();
      navigate('/admin/login?reset=1', { replace: true });
    },
    onError: (e) => {
      const r = rateLimit(e);
      if (r) startWait(r.seconds);
      if (e instanceof ApiError && e.rule === 'AUTH-LINK-INVALID') setLinkDead(true);
      setTimeout(() => pwRef.current?.focus(), 0);
    },
  });

  if (!token || linkDead) {
    return (
      <AuthShell heading={tl('reset.invalid.title')}>
        <p role="alert">{tl('reset.invalid.body')}</p>
        <Link to="/admin/mot-de-passe-oublie" className="btn btn-primary btn-lg">
          {tl('reset.invalid.cta')}
        </Link>
      </AuthShell>
    );
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (wait > 0 || !token) return;
    const problem = checkPasswordLength(pw);
    if (problem) return fail(problem === 'too_short' ? 'reset.err.too_short' : 'reset.err.too_long');
    if (pw !== again) return fail('reset.mismatch');
    setLocalErr(null);
    reset.mutate({ token, password: pw });
  }
  function fail(k: LoginKey) {
    reset.reset();
    setLocalErr(k);
    pwRef.current?.focus();
  }

  const e = reset.error;
  const rl = rateLimit(e);
  let err: string | null = localErr ? tl(localErr) : null;
  if (!err && e) {
    if (rl) err = tl('reset.err.rate', { d: waitText(wait > 0 ? wait : rl.seconds) });
    else if (e instanceof ApiError && e.rule === 'AUTH-PASSWORD-POLICY') {
      const reason = e.details?.reason;
      const known = REASONS.find((r) => r === reason);
      err = known ? tl(`reset.err.${known}`) : tl('reset.err.policy');
    } else err = tl('reset.err.generic');
  }
  const type = shown ? 'text' : 'password';

  return (
    <AuthShell heading={tl('reset.heading')}>
      <form onSubmit={submit} noValidate className="stack">
        <p className="muted">{tl('reset.intro')}</p>
        <div className="field">
          <label htmlFor="reset-pw">{tl('reset.new')}</label>
          <input
            ref={pwRef}
            id="reset-pw"
            className="input input-lg"
            type={type}
            autoComplete="new-password"
            value={pw}
            onChange={(ev) => setPw(ev.target.value)}
            aria-invalid={!!err}
            aria-describedby={err ? 'reset-policy reset-err' : 'reset-policy'}
            autoFocus
          />
          <span id="reset-policy" className="muted small">
            {tl('reset.policy')}
          </span>
        </div>
        <div className="field">
          <label htmlFor="reset-again">{tl('reset.confirm')}</label>
          <input
            id="reset-again"
            className="input input-lg"
            type={type}
            autoComplete="new-password"
            value={again}
            onChange={(ev) => setAgain(ev.target.value)}
          />
          <PasswordToggle shown={shown} onToggle={() => setShown((v) => !v)} label={tl('reset.show')} />
        </div>
        {err && (
          <p id="reset-err" className="form-error" role="alert">
            {err}
          </p>
        )}
        <button type="submit" className="btn btn-primary btn-lg" disabled={reset.isPending || wait > 0}>
          {reset.isPending ? tl('reset.submitting') : wait > 0 ? `${tl('reset.submit')} (${waitText(wait)})` : tl('reset.submit')}
        </button>
      </form>
    </AuthShell>
  );
}
