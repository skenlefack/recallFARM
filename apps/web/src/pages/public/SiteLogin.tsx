import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { ApiError } from '../../api/client';
import { memorySession, signupApi } from '../../api/signup';
import { tl, waitText, type LoginKey } from '../../lib/authI18n';
import { t } from '../../lib/i18n';
import { ensureSignupTexts } from '../../lib/i18n-signup';
import { parseIdentifier } from '../../lib/identifier';
import { PASSWORD_MAX } from '../../lib/passwordPolicy';
import { rateLimit } from '../../lib/rateLimit';
import { useCountdown } from '../../lib/useCountdown';
import { SiteCardPage } from './SiteCard';
import { useDocumentTitle } from './SiteChrome';

ensureSignupTexts();

/** Lien de telechargement de l'application (variable de construction, jamais en dur). */
function appUrl(): string | null {
  const u = import.meta.env.VITE_APP_DOWNLOAD_URL as string | undefined;
  return u && /^https:\/\//.test(u) ? u : null;
}

/**
 * Connexion du site (D-13) : telephone ou e-mail + mot de passe (POST /v1/auth/login), au style du site public (decision du PO,
 * Q-WEB-MDP-05). Les jetons restent en MEMOIRE (jamais localStorage) ; l'espace eleveur web arrive en P1.5, l'ecran de fin le dit.
 * La console /admin a sa propre connexion. Erreurs : textes de x-public-page.login_errors, sans bouton de renvoi lie a l'identifiant.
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

  if (done) {
    const url = appUrl();
    return (
      <SiteCardPage done>
        <h1 className="signup-title">{t('site.login.done.title')}</h1>
        <p role="status">{t('site.login.done.body')}</p>
        {url ? (
          <a href={url} className="pill pill-lime signup-btn" rel="noopener">
            {t('confirm.app')}
          </a>
        ) : (
          <p className="sf-hint">{t('confirm.app.soon')}</p>
        )}
        <div>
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
        </div>
      </SiteCardPage>
    );
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (wait > 0) return;
    const id = parseIdentifier(identifier);
    if (!id) {
      login.reset();
      setLocalErr({ field: 'identifier', key: 'login.identifier.invalid' });
      document.getElementById('sl-id')?.focus();
      return;
    }
    if (!password) {
      login.reset();
      setLocalErr({ field: 'password', key: 'login.password.required' });
      document.getElementById('sl-pw')?.focus();
      return;
    }
    setLocalErr(null);
    login.mutate({ identifier: id.value, password });
  }

  /** 401 : un seul texte ; 403 AUTH-EMAIL-UNVERIFIED : compte sans aucune preuve ; 429 : attente. */
  function serverError(): string | null {
    const e = login.error;
    if (!e) return null;
    const r = rateLimit(e);
    if (r) return wait > 0 ? tl(busy ? 'login.error.busy' : 'login.error.rate', { d: waitText(wait) }) : null;
    if (e instanceof ApiError) {
      if (e.status === 401) return t('site.login.error.credentials');
      if (e.status === 403 && e.rule === 'AUTH-EMAIL-UNVERIFIED') return t('site.login.error.unverified');
      if (e.status === 403 && e.rule === 'AUTH-ACCOUNT-INACTIVE') return tl('login.error.inactive');
      if (e.status === 422) return tl('login.error.form');
    }
    return tl('login.error.generic');
  }

  const srvErr = serverError();
  const idErr = localErr?.field === 'identifier' ? tl(localErr.key) : null;
  const pwErr = localErr?.field === 'password' ? tl(localErr.key) : null;

  return (
    <SiteCardPage>
      <h1 className="signup-title">{tl('login.heading')}</h1>
      {params.get('reset') && (
        <p className="signup-ok" role="status">
          {t('site.login.reset.done')}
        </p>
      )}
      <form onSubmit={submit} noValidate className="signup-form" aria-label={tl('login.heading')}>
        <div className={`sf${idErr ? ' has-err' : ''}`}>
          <label htmlFor="sl-id">{tl('login.identifier.label')}</label>
          <input
            id="sl-id"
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
          <span id="sl-id-hint" className="sf-hint">
            {tl('login.identifier.hint')}
          </span>
          {idErr && (
            <span id="sl-id-err" className="sf-err">
              {idErr}
            </span>
          )}
        </div>
        <div className={`sf${pwErr ? ' has-err' : ''}`}>
          <label htmlFor="sl-pw">{tl('login.password.label')}</label>
          <input
            id="sl-pw"
            type={shown ? 'text' : 'password'}
            autoComplete="current-password"
            maxLength={PASSWORD_MAX}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={!!pwErr}
            aria-describedby={pwErr ? 'sl-pw-err' : undefined}
          />
          <button type="button" className="link-btn" aria-pressed={shown} onClick={() => setShown((v) => !v)}>
            {tl('login.password.show')}
          </button>
          {pwErr && (
            <span id="sl-pw-err" className="sf-err">
              {pwErr}
            </span>
          )}
        </div>
        {srvErr && (
          <p className="signup-banner" role="alert">
            {srvErr}
          </p>
        )}
        <div className="signup-actions">
          <button type="submit" className="pill pill-lime signup-btn" disabled={login.isPending || wait > 0}>
            {login.isPending ? tl('login.submitting') : wait > 0 ? tl('login.submit.in', { d: waitText(wait) }) : tl('login.submit')}
          </button>
        </div>
        <p className="signup-sub">
          <Link to="/mot-de-passe-oublie" className="link-btn">
            {tl('login.forgot')}
          </Link>
        </p>
        <p className="signup-sub">
          {t('site.login.noaccount')} <Link to="/inscription">{t('site.login.create')}</Link>
        </p>
        <p className="signup-sub">
          <Link to="/admin/login">{t('site.login.admin')}</Link>
        </p>
      </form>
    </SiteCardPage>
  );
}
