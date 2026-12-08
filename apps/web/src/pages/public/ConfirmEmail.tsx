import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ApiError } from '../../api/client';
import { signupApi, type EmailVerified } from '../../api/signup';
import { waitText } from '../../lib/authI18n';
import { forgetFragmentToken, takeFragmentToken } from '../../lib/fragmentToken';
import { getLocale, t } from '../../lib/i18n';
import { ensureSignupTexts } from '../../lib/i18n-signup';
import { rateLimit } from '../../lib/rateLimit';
import { useCountdown } from '../../lib/useCountdown';
import { SiteFooter, SiteHeader, useDocumentTitle } from './SiteChrome';

import '../../styles/signup.css';
ensureSignupTexts();

/** Date metier YYYY-MM-DD du fuseau du pays, affichee sans decalage d'heure (midi local : jamais de bascule de jour). */
export function formatDay(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Intl.DateTimeFormat(getLocale(), { dateStyle: 'long' }).format(new Date(y, m - 1, d, 12));
}

/** Lien de telechargement de l'application : variable de construction fournie par l'exploitation (Q-WEB-INS-03), jamais en dur. */
function appUrl(): string | null {
  const u = import.meta.env.VITE_APP_DOWNLOAD_URL as string | undefined;
  return u && /^https:\/\//.test(u) ? u : null;
}

type Outcome =
  | { kind: 'done'; v: EmailVerified }
  | { kind: 'invalid' }
  | { kind: 'phone_taken' }
  | { kind: 'email_taken' }
  | { kind: 'rate'; seconds: number }
  | { kind: 'error' };

function outcomeOf(e: unknown): Outcome {
  if (e instanceof ApiError) {
    if (e.rule === 'AUTH-LINK-INVALID') return { kind: 'invalid' };
    if (e.rule === 'SIGNUP-PHONE-TAKEN') return { kind: 'phone_taken' };
    if (e.rule === 'SIGNUP-EMAIL-TAKEN') return { kind: 'email_taken' };
    const r = rateLimit(e);
    if (r) return { kind: 'rate', seconds: r.seconds };
    // Forme de jeton refusee (422 VALIDATION_ERROR) : meme issue qu'un lien invalide.
    if (e.code === 'VALIDATION_ERROR') return { kind: 'invalid' };
  }
  return { kind: 'error' };
}

/**
 * Page du lien de confirmation (`/compte/confirmer#t=<jeton>`). Le jeton est capte et efface de la barre d'adresse avant le rendu
 * (main.tsx), garde en memoire, puis poste a l'API une seule fois. AUCUNE session n'est ouverte : un bouton mene a la connexion.
 */
export default function ConfirmEmail() {
  useDocumentTitle(t('confirm.doc'));
  const [token] = useState(() => takeFragmentToken());
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [wait, startWait] = useCountdown();
  const sent = useRef(false);
  const head = useRef<HTMLHeadingElement>(null);

  const verify = useMutation({
    mutationFn: (tok: string) => signupApi.verifyEmail(tok),
    onSuccess: (v) => {
      forgetFragmentToken();
      setOutcome({ kind: 'done', v });
    },
    onError: (e) => {
      const o = outcomeOf(e);
      // Le jeton est consomme par tout resultat definitif ; seuls la limite et le reseau le laissent valable.
      if (o.kind !== 'rate' && o.kind !== 'error') forgetFragmentToken();
      if (o.kind === 'rate') startWait(o.seconds);
      setOutcome(o);
    },
  });

  // Envoi automatique au chargement (une seule fois, meme sous StrictMode).
  useEffect(() => {
    if (token && !sent.current) {
      sent.current = true;
      verify.mutate(token);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => {
    if (outcome) head.current?.focus();
  }, [outcome]);

  function retry() {
    const tok = takeFragmentToken();
    if (tok) {
      setOutcome(null);
      verify.mutate(tok);
    }
  }

  if (!token && !outcome) {
    return (
      <Page>
        <h1 className="signup-title" ref={head} tabIndex={-1}>
          {t('confirm.reopen.title')}
        </h1>
        <p role="alert">{t('confirm.reopen.body')}</p>
        <NewLink />
      </Page>
    );
  }

  if (!outcome) {
    return (
      <Page>
        <h1 className="signup-title" ref={head} tabIndex={-1}>
          {t('confirm.created.title')}
        </h1>
        <p role="status" aria-busy="true">
          {t('confirm.loading')}
        </p>
      </Page>
    );
  }

  switch (outcome.kind) {
    case 'done': {
      const { status, trial, trial_last_day } = outcome.v;
      if (status === 'adresse_confirmee')
        return (
          <Page>
            <h1 className="signup-title" ref={head} tabIndex={-1}>
              {t('confirm.address.title')}
            </h1>
            <p role="status">{t('confirm.address')}</p>
            <LoginButton />
          </Page>
        );
      const text =
        trial === 'essai_demarre' && trial_last_day
          ? t('confirm.trial', { date: formatDay(trial_last_day) })
          : trial === 'essai_indisponible'
            ? t('confirm.unavailable')
            : t('confirm.used');
      const readOnly = !(trial === 'essai_demarre' && trial_last_day);
      return (
        <Page>
          <h1 className="signup-title" ref={head} tabIndex={-1}>
            {t('confirm.created.title')}
          </h1>
          <p role="status" className="signup-trial">
            {text}
          </p>
          <p className="signup-p">{t('confirm.noSession')}</p>
          <div className="signup-actions">
            <LoginButton />
            {readOnly && (
              <Link to="/#tarifs" className="pill pill-outline-dark signup-btn">
                {t('confirm.plans')}
              </Link>
            )}
          </div>
          <AppLink />
        </Page>
      );
    }
    case 'invalid':
      return (
        <Page>
          <h1 className="signup-title" ref={head} tabIndex={-1}>
            {t('confirm.invalid.title')}
          </h1>
          <p role="alert">{t('confirm.invalid')}</p>
          <div className="signup-actions">
            <LoginButton />
          </div>
          <NewLink />
        </Page>
      );
    case 'phone_taken':
    case 'email_taken':
      return (
        <Page>
          <h1 className="signup-title" ref={head} tabIndex={-1}>
            {t(`confirm.${outcome.kind}.title`)}
          </h1>
          <p role="alert">{t(`confirm.${outcome.kind}`)}</p>
          <LoginButton />
        </Page>
      );
    case 'rate':
    case 'error':
      return (
        <Page>
          <h1 className="signup-title" ref={head} tabIndex={-1}>
            {t('confirm.error.title')}
          </h1>
          <p role="alert">{outcome.kind === 'rate' ? (wait > 0 ? t('confirm.rate', { d: waitText(wait) }) : t('confirm.error')) : t('confirm.error')}</p>
          <button type="button" className="pill pill-lime signup-btn" disabled={wait > 0 || verify.isPending} onClick={retry}>
            {t('confirm.retry')}
          </button>
        </Page>
      );
  }
}

function LoginButton() {
  return (
    <Link to="/connexion" className="pill pill-lime signup-btn">
      {t('confirm.login')}
    </Link>
  );
}

function AppLink() {
  const url = appUrl();
  return url ? (
    <a href={url} className="link-btn" rel="noopener">
      {t('confirm.app')}
    </a>
  ) : (
    <p className="sf-hint">{t('confirm.app.soon')}</p>
  );
}

/** Demande d'un nouveau lien (POST /v1/auth/email/resend) : meme reponse que l'inscription existe ou non. */
function NewLink() {
  const [email, setEmail] = useState('');
  const [bad, setBad] = useState(false);
  const [wait, startWait] = useCountdown();
  const resend = useMutation({
    mutationFn: (id: string) => signupApi.resend(id),
    onSuccess: (r) => startWait(r.retry_after_s),
    onError: (e) => {
      const rl = rateLimit(e);
      if (rl) startWait(rl.seconds);
    },
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    const id = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(id)) {
      setBad(true);
      return;
    }
    setBad(false);
    resend.mutate(id);
  }
  return (
    <form className="signup-form" onSubmit={submit} noValidate aria-label={t('confirm.newlink')}>
      <div className={`sf${bad ? ' has-err' : ''}`}>
        <label htmlFor="nl-email">{t('confirm.newlink.email')}</label>
        <input
          id="nl-email"
          type="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setBad(false);
          }}
          aria-invalid={bad}
          aria-describedby={bad ? 'nl-err' : undefined}
        />
        {bad && (
          <span id="nl-err" className="sf-err" role="alert">
            {t('confirm.newlink.bad')}
          </span>
        )}
      </div>
      <div className="signup-actions">
        <button type="submit" className="pill pill-outline-dark signup-btn" disabled={resend.isPending || wait > 0}>
          {wait > 0 ? t('mail.resend.in', { d: waitText(wait) }) : t('confirm.newlink.send')}
        </button>
      </div>
      {resend.isSuccess && (
        <p className="signup-ok" role="status">
          {t('mail.resend.sent')}
        </p>
      )}
      {resend.isError && !rateLimit(resend.error) && (
        <p className="signup-banner" role="alert">
          {t('mail.resend.error')}
        </p>
      )}
    </form>
  );
}

function Page({ children }: { children: ReactNode }) {
  return (
    <div className="site">
      <a href="#main" className="skip-link">
        Aller au contenu
      </a>
      <SiteHeader />
      <main id="main" className="signup-main on-light">
        <div className="wrap signup-wrap">
          <div className="signup-card signup-done">{children}</div>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
