import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { session } from '../../api/session';
import { ApiError } from '../../api/client';
import { api } from '../../api/endpoints';
import { tl, waitText, type LoginKey } from '../../lib/authI18n';
import { forgetFragmentToken, takeFragmentToken } from '../../lib/fragmentToken';
import { checkPasswordLength, PASSWORD_MAX } from '../../lib/passwordPolicy';
import { resetOrigin, rememberResetOrigin } from '../../lib/resetOrigin';
import { rateLimit } from '../../lib/rateLimit';
import { useCountdown } from '../../lib/useCountdown';
import { SiteCardPage } from './SiteCard';
import { useDocumentTitle } from './SiteChrome';

const REASONS = ['too_short', 'too_long', 'too_common', 'contains_identifier'] as const;
type Field = 'pw' | 'again';

/**
 * Page du lien de reinitialisation (`/compte/nouveau-mot-de-passe#t=<jeton>`), ouverte depuis l'e-mail ou depuis la commande
 * d'exploitation. Le jeton est capte et efface de la barre d'adresse avant le rendu (main.tsx), garde en memoire, puis poste
 * a l'API dans le corps de la requete. Aucun autre usage : ni journal, ni stockage, ni lien sortant.
 */
export default function ResetPassword() {
  useDocumentTitle(tl('reset.title'));
  const navigate = useNavigate();
  const [token] = useState(() => takeFragmentToken());
  const [linkDead, setLinkDead] = useState(false);
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [shown, setShown] = useState(false);
  const [localErr, setLocalErr] = useState<{ key: LoginKey; field: Field } | null>(null);
  const [wait, startWait] = useCountdown();
  const pwRef = useRef<HTMLInputElement>(null);
  const againRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => forgetFragmentToken(), []);

  const reset = useMutation({
    mutationFn: (v: { token: string; password: string }) => api.resetPassword(v.token, v.password),
    onSuccess: () => {
      forgetFragmentToken();
      // Les sessions du compte sont revoquees par le serveur : l'appareil repart d'une session locale vide.
      session.clear();
      const fromSite = resetOrigin() === 'site';
      rememberResetOrigin('admin');
      navigate(fromSite ? '/connexion?reset=1' : '/admin/login?reset=1', { replace: true });
    },
    onError: (e) => {
      const r = rateLimit(e);
      if (r) startWait(r.seconds);
      if (e instanceof ApiError && e.rule === 'AUTH-LINK-INVALID') setLinkDead(true);
      setTimeout(() => pwRef.current?.focus(), 0);
    },
  });

  if (!token || linkDead) {
    // Sans jeton (page rechargee, lien tronque) : on demande de rouvrir le lien ; avec un jeton refuse : lien expire ou deja utilise.
    const reopen = !token && !linkDead;
    return (
      <SiteCardPage done>
        <h1 className="signup-title">{tl(reopen ? 'reset.reopen.title' : 'reset.invalid.title')}</h1>
        <p role="alert">{tl(reopen ? 'reset.reopen.body' : 'reset.invalid.body')}</p>
        <Link to={resetOrigin() === 'site' ? '/mot-de-passe-oublie' : '/admin/mot-de-passe-oublie'} className="pill pill-lime signup-btn">
          {tl('reset.invalid.cta')}
        </Link>
      </SiteCardPage>
    );
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (wait > 0 || !token) return;
    const problem = checkPasswordLength(pw);
    if (problem) return fail(problem === 'too_short' ? 'reset.err.too_short' : 'reset.err.too_long', 'pw');
    if (pw !== again) return fail('reset.mismatch', 'again');
    setLocalErr(null);
    reset.mutate({ token, password: pw });
  }
  function fail(key: LoginKey, field: Field) {
    reset.reset();
    setLocalErr({ key, field });
    (field === 'pw' ? pwRef : againRef).current?.focus();
  }

  const e = reset.error;
  const rl = rateLimit(e);
  let err: string | null = localErr ? tl(localErr.key) : null;
  const errField: Field = localErr?.field ?? 'pw';
  if (!err && e) {
    if (rl) err = wait > 0 ? tl('reset.err.rate', { d: waitText(wait) }) : null;
    else if (e instanceof ApiError && e.rule === 'AUTH-PASSWORD-POLICY') {
      const known = REASONS.find((r) => r === e.details?.reason);
      err = known ? tl(`reset.err.${known}`) : tl('reset.err.policy');
    } else if (e instanceof ApiError && e.code === 'VALIDATION_ERROR') err = tl('reset.err.form');
    else err = tl('reset.err.generic');
  }
  const type = shown ? 'text' : 'password';
  const bad = (f: Field) => !!err && errField === f;

  return (
    <SiteCardPage>
      <h1 className="signup-title">{tl('reset.heading')}</h1>
      <form onSubmit={submit} noValidate className="signup-form" aria-label={tl('reset.heading')}>
        <p className="signup-p">{tl('reset.intro')}</p>
        <div className={`sf${bad('pw') ? ' has-err' : ''}`}>
          <label htmlFor="reset-pw">{tl('reset.new')}</label>
          <input
            ref={pwRef}
            id="reset-pw"
            type={type}
            autoComplete="new-password"
            maxLength={PASSWORD_MAX}
            value={pw}
            onChange={(ev) => setPw(ev.target.value)}
            aria-invalid={bad('pw')}
            aria-describedby={bad('pw') ? 'reset-policy reset-err' : 'reset-policy'}
            autoFocus
          />
          <span id="reset-policy" className="sf-hint">
            {tl('reset.policy')}
          </span>
        </div>
        <div className={`sf${bad('again') ? ' has-err' : ''}`}>
          <label htmlFor="reset-again">{tl('reset.confirm')}</label>
          <input
            ref={againRef}
            id="reset-again"
            type={type}
            autoComplete="new-password"
            maxLength={PASSWORD_MAX}
            value={again}
            onChange={(ev) => setAgain(ev.target.value)}
            aria-invalid={bad('again')}
            aria-describedby={bad('again') ? 'reset-err' : undefined}
          />
          <button type="button" className="link-btn" aria-pressed={shown} onClick={() => setShown((v) => !v)}>
            {tl('reset.show')}
          </button>
        </div>
        {err && (
          <p id="reset-err" className="signup-banner" role="alert">
            {err}
          </p>
        )}
        <button type="submit" className="pill pill-lime signup-btn" disabled={reset.isPending || wait > 0}>
          {reset.isPending ? tl('reset.submitting') : wait > 0 ? tl('reset.submit.in', { d: waitText(wait) }) : tl('reset.submit')}
        </button>
      </form>
    </SiteCardPage>
  );
}
