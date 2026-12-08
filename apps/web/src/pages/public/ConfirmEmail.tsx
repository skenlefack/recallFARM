import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ApiError } from '../../api/client';
import { signupApi, type EmailVerified, type LinkPreview } from '../../api/signup';
import { waitText } from '../../lib/authI18n';
import { forgetFragmentToken, takeFragmentToken } from '../../lib/fragmentToken';
import { getLocale, t } from '../../lib/i18n';
import { ensureSignupTexts } from '../../lib/i18n-signup';
import { rateLimit } from '../../lib/rateLimit';
import { useCountdown } from '../../lib/useCountdown';
import { useDocumentTitle } from './SiteChrome';
import { SiteCardPage } from './SiteCard';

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
  | { kind: 'refused' }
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

type Phase = { k: 'preview' } | { k: 'ready'; p: LinkPreview } | { k: 'outcome'; o: Outcome };

/** Date et heure de la demande, dans la langue de l'interface et le fuseau de l'appareil. */
function formatWhen(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : new Intl.DateTimeFormat(getLocale(), { dateStyle: 'long', timeStyle: 'short' }).format(d);
}

/**
 * Page du lien de confirmation (`/compte/confirmer#t=<jeton>`). Le jeton est capte et efface de la barre d'adresse avant le rendu
 * (main.tsx) et garde en memoire. Au chargement : action `apercu` (le lien n'est pas consomme). Confirmer ou refuser : au clic
 * seulement, jamais d'envoi automatique ; confirmer exige le mot de passe choisi a l'inscription. AUCUNE session n'est ouverte.
 */
export default function ConfirmEmail() {
  useDocumentTitle(t('confirm.doc'));
  const [token] = useState(() => takeFragmentToken());
  const [phase, setPhase] = useState<Phase>({ k: 'preview' });
  const [wait, startWait] = useCountdown();
  const sent = useRef(false);
  const head = useRef<HTMLHeadingElement>(null);

  const finish = (o: Outcome) => {
    // Le jeton est consomme par tout resultat definitif ; seuls la limite et le reseau le laissent valable.
    if (o.kind !== 'rate' && o.kind !== 'error') forgetFragmentToken();
    if (o.kind === 'rate') startWait(o.seconds);
    setPhase({ k: 'outcome', o });
  };

  const preview = useMutation({
    mutationFn: (tok: string) => signupApi.previewLink(tok),
    onSuccess: (p) => setPhase({ k: 'ready', p }),
    onError: (e) => finish(outcomeOf(e)),
  });

  // Apercu automatique au chargement (une seule fois, meme sous StrictMode) : il ne consomme rien.
  useEffect(() => {
    if (token && !sent.current) {
      sent.current = true;
      preview.mutate(token);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => {
    head.current?.focus();
  }, [phase.k]);

  function retryPreview() {
    const tok = takeFragmentToken();
    if (tok) {
      setPhase({ k: 'preview' });
      preview.mutate(tok);
    }
  }

  if (!token && phase.k === 'preview') {
    return (
      <SiteCardPage done>
        <h1 className="signup-title" ref={head} tabIndex={-1}>
          {t('confirm.reopen.title')}
        </h1>
        <p role="alert">{t('confirm.reopen.body')}</p>
        <NewLink />
      </SiteCardPage>
    );
  }

  if (phase.k === 'preview') {
    return (
      <SiteCardPage done>
        <h1 className="signup-title" ref={head} tabIndex={-1}>
          {t('confirm.loading.title')}
        </h1>
        <p role="status" aria-busy="true">
          {t('confirm.loading')}
        </p>
      </SiteCardPage>
    );
  }

  if (phase.k === 'ready') return <ConfirmChoice preview={phase.p} headRef={head} onDone={finish} />;

  const outcome = phase.o;
  switch (outcome.kind) {
    case 'done': {
      const { status, trial, trial_last_day } = outcome.v;
      if (status === 'adresse_confirmee')
        return (
          <SiteCardPage done>
            <h1 className="signup-title" ref={head} tabIndex={-1}>
              {t('confirm.address.title')}
            </h1>
            <p role="status">{t('confirm.address')}</p>
            <LoginButton />
          </SiteCardPage>
        );
      const text =
        trial === 'essai_demarre' && trial_last_day
          ? t('confirm.trial', { date: formatDay(trial_last_day) })
          : trial === 'essai_indisponible'
            ? t('confirm.unavailable')
            : t('confirm.used');
      const readOnly = !(trial === 'essai_demarre' && trial_last_day);
      return (
        <SiteCardPage done>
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
        </SiteCardPage>
      );
    }
    case 'refused':
      return (
        <SiteCardPage done>
          <h1 className="signup-title" ref={head} tabIndex={-1}>
            {t('confirm.refused.title')}
          </h1>
          <p role="status">{t('confirm.refused')}</p>
          <Link to="/" className="pill pill-outline-dark signup-btn">
            {t('confirm.home')}
          </Link>
        </SiteCardPage>
      );
    case 'invalid':
      return (
        <SiteCardPage done>
          <h1 className="signup-title" ref={head} tabIndex={-1}>
            {t('confirm.invalid.title')}
          </h1>
          <p role="alert">{t('confirm.invalid')}</p>
          <div className="signup-actions">
            <LoginButton />
          </div>
          <NewLink />
        </SiteCardPage>
      );
    case 'phone_taken':
    case 'email_taken':
      return (
        <SiteCardPage done>
          <h1 className="signup-title" ref={head} tabIndex={-1}>
            {t(`confirm.${outcome.kind}.title`)}
          </h1>
          <p role="alert">{t(`confirm.${outcome.kind}`)}</p>
          <LoginButton />
        </SiteCardPage>
      );
    case 'rate':
    case 'error':
      return (
        <SiteCardPage done>
          <h1 className="signup-title" ref={head} tabIndex={-1}>
            {t('confirm.error.title')}
          </h1>
          <p role="alert">{outcome.kind === 'rate' ? (wait > 0 ? t('confirm.rate', { d: waitText(wait) }) : t('confirm.error')) : t('confirm.error')}</p>
          <button type="button" className="pill pill-lime signup-btn" disabled={wait > 0} onClick={retryPreview}>
            {t('confirm.retry')}
          </button>
        </SiteCardPage>
      );
  }
}

/** Apercu affiche : « Creer le compte du numero … ? », mot de passe choisi a l'inscription, « Oui, creer mon compte » / « Ce n'est pas moi ». */
function ConfirmChoice({ preview, headRef, onDone }: { preview: LinkPreview; headRef: RefObject<HTMLHeadingElement>; onDone: (o: Outcome) => void }) {
  const [pw, setPw] = useState('');
  const [shown, setShown] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [empty, setEmpty] = useState(false);
  const [limited, setLimited] = useState(false);
  const [wait, startWait] = useCountdown();
  const signup = preview.purpose === 'inscription';

  const fail = (e: unknown) => {
    if (e instanceof ApiError && e.rule === 'AUTH-SIGNUP-PASSWORD') {
      const left = Number(e.details?.attempts_left);
      // Cinq echecs : le serveur revoque le lien (la demande reste confirmable par un nouveau lien).
      if (left === 0) return onDone({ kind: 'invalid' });
      setMsg(Number.isFinite(left) ? t(signup ? 'confirm.pw.bad.left' : 'confirm.pw.bad.left.account', { n: String(left) }) : t(signup ? 'confirm.pw.bad' : 'confirm.pw.bad.account'));
      return;
    }
    const o = outcomeOf(e);
    if (o.kind === 'rate') {
      startWait(o.seconds);
      setLimited(true);
      setMsg(null);
    } else if (o.kind === 'error') setMsg(t('confirm.error'));
    else onDone(o);
  };

  const confirm = useMutation({
    mutationFn: (v: { token: string; password: string }) => signupApi.confirmLink(v.token, v.password),
    onSuccess: (v) => onDone({ kind: 'done', v }),
    onError: fail,
  });
  const refuse = useMutation({
    mutationFn: (token: string) => signupApi.refuseLink(token),
    onSuccess: () => onDone({ kind: 'refused' }),
    onError: fail,
  });
  const busy = confirm.isPending || refuse.isPending;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (wait > 0 || busy) return;
    const tok = takeFragmentToken();
    if (!tok) return onDone({ kind: 'error' });
    if (!pw) {
      setEmpty(true);
      document.getElementById('cf-pw')?.focus();
      return;
    }
    setEmpty(false);
    setMsg(null);
    setLimited(false);
    confirm.mutate({ token: tok, password: pw });
  }
  function decline() {
    const tok = takeFragmentToken();
    if (!tok || busy) return onDone({ kind: 'error' });
    setMsg(null);
    refuse.mutate(tok);
  }

  // Apres un 429 le message suit le decompte vivant, puis devient « dans un instant ».
  const limitText = limited ? (wait > 0 ? t('confirm.rate', { d: waitText(wait) }) : t('confirm.rate.nowait')) : null;
  const err = empty ? t(signup ? 'confirm.pw.required' : 'confirm.pw.required.account') : (limitText ?? msg);
  const vars = { phone: preview.phone_masked, when: formatWhen(preview.requested_at) };

  return (
    <SiteCardPage>
      <h1 className="signup-title" ref={headRef} tabIndex={-1}>
        {t(signup ? 'confirm.ready.title' : 'confirm.ready.title.address')}
      </h1>
      <p className="signup-p">{t(signup ? 'confirm.ask' : 'confirm.ask.address', vars)}</p>
      <p className="sf-hint">{t('confirm.ask.hint')}</p>
      <form className="signup-form" onSubmit={submit} noValidate aria-label={t(signup ? 'confirm.ready.title' : 'confirm.ready.title.address')}>
        <div className={`sf${err ? ' has-err' : ''}`}>
          <label htmlFor="cf-pw">{t(signup ? 'confirm.pw' : 'confirm.pw.account')}</label>
          <input
            id="cf-pw"
            type={shown ? 'text' : 'password'}
            autoComplete="current-password"
            maxLength={128}
            value={pw}
            onChange={(e) => {
              setPw(e.target.value);
              setEmpty(false);
            }}
            aria-invalid={!!err}
            aria-describedby={err ? 'cf-err' : undefined}
          />
          <button type="button" className="link-btn" aria-pressed={shown} onClick={() => setShown((v) => !v)}>
            {t('signup.password.show')}
          </button>
          {err && (
            <span id="cf-err" className="sf-err" role="alert">
              {err}
            </span>
          )}
        </div>
        <div className="signup-actions">
          <button type="submit" className="pill pill-lime signup-btn" disabled={busy || wait > 0}>
            {t(signup ? 'confirm.yes' : 'confirm.yes.address')}
          </button>
          <button type="button" className="pill pill-outline-dark signup-btn" disabled={busy} onClick={decline}>
            {t('confirm.no')}
          </button>
        </div>
      </form>
    </SiteCardPage>
  );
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
