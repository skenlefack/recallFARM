import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import '../../styles/admin.css';
import { ApiError } from '../../api/client';
import { memorySession, signupApi } from '../../api/signup';
import { AuthShell, PasswordToggle } from '../../components/AuthShell';
import { tl, waitText, type LoginKey } from '../../lib/authI18n';
import { t } from '../../lib/i18n';
import { ensureSignupTexts } from '../../lib/i18n-signup';
import { parseIdentifier } from '../../lib/identifier';
import { PASSWORD_MAX } from '../../lib/passwordPolicy';
import { rateLimit } from '../../lib/rateLimit';
import { useCountdown } from '../../lib/useCountdown';
import { useDocumentTitle } from './SiteChrome';

ensureSignupTexts();

/** Lien de telechargement de l'application (variable de construction, jamais en dur). */
function appUrl(): string | null {
  const u = import.meta.env.VITE_APP_DOWNLOAD_URL as string | undefined;
  return u && /^https:\/\//.test(u) ? u : null;
}

/**
 * Connexion du site (D-13) : telephone ou e-mail + mot de passe (POST /v1/auth/login). Les jetons restent en MEMOIRE
 * (jamais localStorage) ; l'espace eleveur web arrive en P1.5, l'ecran de fin le dit. La console /admin a sa propre connexion.
 */
export default function SiteLogin() {
  useDocumentTitle(t('site.login.doc'));
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [shown, setShown] = useState(false);
  const [localErr, setLocalErr] = useState<{ field: 'identifier' | 'password'; key: LoginKey } | null>(null);
  const [wait, startWait] = useCountdown();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [resendNote, setResendNote] = useState<'sent' | 'error' | null>(null);
  const [params] = useSearchParams();

  const login = useMutation({
    mutationFn: (v: { identifier: string; password: string }) => signupApi.login(v.identifier, v.password),
    onSuccess: (r) => {
      memorySession.set(r.access_token, r.refresh_token);
      setPassword('');
      setDone(true);
    },
    onError: (e) => {
      const r = rateLimit(e);
      setBusy(!!r?.busy);
      if (r) startWait(r.seconds);
    },
  });

  const unverified = login.error instanceof ApiError && login.error.status === 403 && login.error.rule === 'AUTH-EMAIL-UNVERIFIED';
  const resend = useMutation({
    mutationFn: (id: string) => signupApi.resend(id),
    onSuccess: () => setResendNote('sent'),
    onError: () => setResendNote('error'),
  });

  if (done) {
    const url = appUrl();
    return (
      <AuthShell heading={t('site.login.done.title')} kicker={t('site.login.kicker')} pitch={t('site.login.pitch')}>
        <p role="status">{t('site.login.done.body')}</p>
        {url ? (
          <a href={url} className="btn btn-primary btn-lg" rel="noopener">
            {t('confirm.app')}
          </a>
        ) : (
          <p className="muted small">{t('confirm.app.soon')}</p>
        )}
        <button
          type="button"
          className="link-btn"
          onClick={() => {
            // Le jeton de rafraichissement est revoque cote serveur en tache de fond ; la session locale est effacee tout de suite.
            const rt = memorySession.refresh;
            if (rt) void signupApi.logout(rt).catch((e: unknown) => console.warn('[connexion] revocation du jeton de rafraichissement impossible', e instanceof Error ? e.message : e));
            memorySession.clear();
            setDone(false);
            login.reset();
          }}
        >
          {t('site.login.logout')}
        </button>
      </AuthShell>
    );
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (wait > 0) return;
    const id = parseIdentifier(identifier);
    if (!id) {
      login.reset();
      setLocalErr({ field: 'identifier', key: 'login.identifier.invalid' });
      return;
    }
    if (!password) {
      login.reset();
      setLocalErr({ field: 'password', key: 'login.password.required' });
      return;
    }
    setLocalErr(null);
    setResendNote(null);
    login.mutate({ identifier: id.value, password });
  }

  function serverError(): string | null {
    const e = login.error;
    if (!e) return null;
    const r = rateLimit(e);
    if (r) return wait > 0 ? tl(busy ? 'login.error.busy' : 'login.error.rate', { d: waitText(wait) }) : null;
    if (e instanceof ApiError) {
      if (e.status === 401) return tl('login.error.credentials');
      if (e.status === 403 && e.rule === 'AUTH-EMAIL-UNVERIFIED') return tl('login.error.unverified');
      if (e.status === 403 && e.rule === 'AUTH-ACCOUNT-INACTIVE') return tl('login.error.inactive');
      if (e.status === 422) return tl('login.error.form');
    }
    return tl('login.error.generic');
  }

  const srvErr = serverError();
  const idErr = localErr?.field === 'identifier' ? tl(localErr.key) : null;
  const pwErr = localErr?.field === 'password' ? tl(localErr.key) : null;

  return (
    <AuthShell heading={tl('login.heading')} kicker={t('site.login.kicker')} pitch={t('site.login.pitch')}>
      {params.get('reset') && (
        <p className="notice notice-ok" role="status">
          {t('site.login.reset.done')}
        </p>
      )}
      <form onSubmit={submit} noValidate className="stack">
        <div className="field">
          <label htmlFor="sl-id">{tl('login.identifier.label')}</label>
          <input
            id="sl-id"
            className="input input-lg"
            type="text"
            inputMode="email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={tl('login.identifier.placeholder')}
            value={identifier}
            onChange={(e) => {
              setIdentifier(e.target.value);
              if (!busy) startWait(0);
            }}
            aria-invalid={!!idErr}
            aria-describedby={idErr ? 'sl-id-hint sl-id-err' : 'sl-id-hint'}
            autoFocus
          />
          <span id="sl-id-hint" className="muted small">
            {tl('login.identifier.hint')}
          </span>
          {idErr && (
            <span id="sl-id-err" className="field-err" role="alert">
              {idErr}
            </span>
          )}
        </div>
        <div className="field">
          <label htmlFor="sl-pw">{tl('login.password.label')}</label>
          <input
            id="sl-pw"
            className="input input-lg"
            type={shown ? 'text' : 'password'}
            autoComplete="current-password"
            maxLength={PASSWORD_MAX}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={!!pwErr}
            aria-describedby={pwErr ? 'sl-pw-err' : undefined}
          />
          <PasswordToggle shown={shown} onToggle={() => setShown((v) => !v)} label={tl('login.password.show')} />
          {pwErr && (
            <span id="sl-pw-err" className="field-err" role="alert">
              {pwErr}
            </span>
          )}
        </div>
        {srvErr && (
          <p className="form-error" role="alert">
            {srvErr}
          </p>
        )}
        {unverified && (
          <div>
            <button
              type="button"
              className="link-btn"
              disabled={resend.isPending}
              onClick={() => {
                const id = parseIdentifier(identifier);
                if (id) resend.mutate(id.value);
              }}
            >
              {t('site.login.resend')}
            </button>
            {resendNote && (
              <p className="muted small" role="status">
                {resendNote === 'sent' ? t('site.login.resend.sent') : t('mail.resend.error')}
              </p>
            )}
          </div>
        )}
        <button type="submit" className="btn btn-primary btn-lg" disabled={login.isPending || wait > 0}>
          {login.isPending ? tl('login.submitting') : wait > 0 ? tl('login.submit.in', { d: waitText(wait) }) : tl('login.submit')}
        </button>
        <Link to="/mot-de-passe-oublie" className="link-btn">
          {tl('login.forgot')}
        </Link>
        <p className="muted small">
          {t('site.login.noaccount')} <Link to="/inscription">{t('site.login.create')}</Link>
        </p>
        <p className="muted small">
          <Link to="/admin/login">{t('site.login.admin')}</Link>
        </p>
      </form>
    </AuthShell>
  );
}
