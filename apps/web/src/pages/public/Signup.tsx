import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { ApiError } from '../../api/client';
import { api, listOf } from '../../api/endpoints';
import { composePhone, newUuid, signupApi, type Country, type LegalText, type RegisterAccepted, type RegisterRequest } from '../../api/signup';
import { getLocale, t } from '../../lib/i18n';
import { ensureSignupTexts } from '../../lib/i18n-signup';
import { PASSWORD_MAX, checkPasswordLength } from '../../lib/passwordPolicy';
import { rateLimit } from '../../lib/rateLimit';
import { useCountdown } from '../../lib/useCountdown';
import { waitText } from '../../lib/authI18n';
import { useDocumentTitle } from './SiteChrome';
import { LeadForm } from './Home';
import { SiteCardPage } from './SiteCard';

ensureSignupTexts();

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const POLICY_REASONS = ['too_short', 'too_long', 'too_common', 'contains_identifier'] as const;

export interface SignupForm {
  country: string;
  phone: string;
  name: string;
  email: string;
  password: string;
  cgu: boolean;
  sms: boolean;
  whatsapp: boolean;
  surveillance: boolean;
}

export interface LegalVersions {
  cgu: string;
  confidentialite: string;
}

/**
 * Corps de POST /v1/auth/register (RegisterDto). Les cases non cochees partent en granted:false (jamais lues comme un retrait).
 * Q-WEB-MDP-01 : la version des CGU accompagne l'accord obligatoire, celle de la politique de confidentialite les accords facultatifs.
 */
export function buildBody(id: string, f: SignupForm, phone: string, v: LegalVersions, locale: 'fr' | 'en'): RegisterRequest {
  const name = f.name.trim();
  return {
    id,
    phone,
    email: f.email.trim().toLowerCase(),
    password: f.password,
    ...(name ? { full_name: name } : {}),
    locale,
    consents: {
      cgu_confidentialite: { granted: true, text_version: v.cgu },
      messages_sms: { granted: f.sms, text_version: v.confidentialite },
      messages_whatsapp: { granted: f.whatsapp, text_version: v.confidentialite },
      surveillance_agregats: { granted: f.surveillance, text_version: v.confidentialite },
    },
  };
}

type FieldName = 'country' | 'phone' | 'email' | 'password' | 'cgu';
export interface Problem {
  field: FieldName | null;
  text: string;
  /** Secondes d'attente avant un nouvel essai (429) et type de limite : le message suit le decompte. */
  wait?: number;
  limit?: 'rate' | 'busy';
  /** Le meme id ne doit pas etre reutilise (409 SIGNUP-IDEMPOTENCY). */
  newId?: boolean;
}

/** Message lisible d'une erreur du contrat (SIGNUP-*, AUTH-PASSWORD-POLICY, VALIDATION_ERROR, 429, reseau). */
export function signupErrorText(e: unknown): Problem {
  if (!(e instanceof ApiError)) return { field: null, text: t('signup.err.generic') };
  if (e.code === 'NETWORK') return { field: null, text: t('signup.err.network') };
  const rl = rateLimit(e);
  if (rl) return { field: null, wait: rl.seconds, limit: rl.busy ? 'busy' : 'rate', text: t(rl.busy ? 'signup.err.busy' : 'signup.err.rate', { d: waitText(rl.seconds) }) };
  if (e.rule === 'AUTH-PASSWORD-POLICY') {
    const known = POLICY_REASONS.find((r) => r === e.details?.reason);
    return { field: 'password', text: t(known ? `signup.password.${known}` : 'signup.password.policy') };
  }
  if (e.rule === 'SIGNUP-CLOSED') return { field: null, text: t('signup.closed') };
  if (e.rule === 'SIGNUP-COUNTRY') return { field: 'phone', text: t('signup.err.country') };
  if (e.rule === 'SIGNUP-IDEMPOTENCY') return { field: null, newId: true, text: t('signup.err.idempotency') };
  if (e.code === 'VALIDATION_ERROR') {
    if (e.fields?.phone) return { field: 'phone', text: t('signup.phone.bad') };
    if (e.fields?.email) return { field: 'email', text: t('signup.email.bad') };
    if (e.fields?.password) return { field: 'password', text: t('signup.password.policy') };
    if (e.fields?.consents) return { field: null, text: t('signup.err.consents') };
  }
  return { field: null, text: t('signup.err.generic') };
}

const empty: SignupForm = { country: '', phone: '', name: '', email: '', password: '', cgu: false, sms: false, whatsapp: false, surveillance: false };

/** URL du lien de developpement, seulement si elle est de ce site (jamais un lien sortant). */
function sameSiteLink(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw, window.location.origin);
    return u.origin === window.location.origin ? u.pathname + u.hash : null;
  } catch {
    return null;
  }
}

function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: string; error?: string | null; children: React.ReactNode }) {
  return (
    <div className={`sf${error ? ' has-err' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && (
        <span id={`${id}-hint`} className="sf-hint">
          {hint}
        </span>
      )}
      {error && (
        <span id={`${id}-err`} className="sf-err">
          {error}
        </span>
      )}
    </div>
  );
}

function describedBy(id: string, hint: boolean, error: boolean): string | undefined {
  const ids = [hint ? `${id}-hint` : '', error ? `${id}-err` : ''].filter(Boolean).join(' ');
  return ids || undefined;
}

function LegalRead({ text }: { text: LegalText }) {
  return (
    <details className="signup-legal">
      <summary>{t('signup.legal.read', { title: text.title })}</summary>
      <div className="signup-legal-body">
        {text.body}
      </div>
    </details>
  );
}

/** Ecran « Verifiez votre boite mail » : adresse saisie, renvoi du lien apres retry_after_s (POST /v1/auth/email/resend). */
function MailSent({ email, accepted, onEdit }: { email: string; accepted: RegisterAccepted; onEdit: () => void }) {
  const [wait, startWait] = useCountdown();
  const [note, setNote] = useState<string | null>(null);
  const [devLink, setDevLink] = useState<string | null>(() => sameSiteLink(accepted.dev_link));
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    head.current?.focus();
    startWait(accepted.retry_after_s);
  }, [accepted.retry_after_s, startWait]);

  const resend = useMutation({
    mutationFn: () => signupApi.resend(email),
    onSuccess: (r) => {
      startWait(r.retry_after_s);
      setNote(t('mail.resend.sent'));
      const l = sameSiteLink(r.dev_link);
      if (l) setDevLink(l);
    },
    onError: (e) => {
      const rl = rateLimit(e);
      if (rl) {
        startWait(rl.seconds);
        setNote(t('mail.resend.rate', { d: waitText(rl.seconds) }));
      } else setNote(t('mail.resend.error'));
    },
  });
  const hours = Math.max(1, Math.round(accepted.expires_in_s / 3600));
  const showDev = import.meta.env.DEV || import.meta.env.VITE_MOCK === '1';

  return (
    <div className="signup-done">
      <h1 className="signup-title" ref={head} tabIndex={-1}>
        {t('mail.title')}
      </h1>
      <p className="signup-p">{t('mail.lead', { email, h: String(hours) })}</p>
      <p className="signup-p">{t('mail.nothing')}</p>
      <div className="signup-actions">
        <button type="button" className="pill pill-lime signup-btn" disabled={resend.isPending || wait > 0} onClick={() => resend.mutate()}>
          {wait > 0 ? t('mail.resend.in', { d: waitText(wait) }) : t('mail.resend')}
        </button>
        <button type="button" className="link-btn" onClick={onEdit}>
          {t('mail.edit')}
        </button>
      </div>
      {note && (
        <p className="signup-ok" role="status">
          {note}
        </p>
      )}
      {showDev && devLink && (
        <p className="signup-dev">
          {t('mail.dev')} : <a href={devLink}>{devLink.split('#')[0]}</a>
        </p>
      )}
    </div>
  );
}

export default function Signup() {
  useDocumentTitle(t('signup.doc'));
  const [params] = useSearchParams();
  const formule = params.get('formule');
  const locale = getLocale();

  const [f, setF] = useState<SignupForm>(empty);
  const [shown, setShown] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<FieldName, string>>>({});
  const [banner, setBanner] = useState<{ text: string; limit?: 'rate' | 'busy' } | null>(null);
  const [accepted, setAccepted] = useState<RegisterAccepted | null>(null);
  // refus a l'envoi (422 SIGNUP-CLOSED) : le nom et le telephone saisis passent au formulaire de rappel
  const [closedAtSend, setClosedAtSend] = useState<{ name: string; phone: string } | null>(null);
  const [wait, startWait] = useCountdown();
  const requestId = useRef<{ id: string; fp: string } | null>(null);
  const title = useRef<HTMLHeadingElement>(null);

  const countriesQ = useQuery({ queryKey: ['countries'], queryFn: signupApi.countries, staleTime: 3_600_000 });
  const cguQ = useQuery({ queryKey: ['legal', 'cgu', locale], queryFn: () => signupApi.legalText('cgu', locale), staleTime: 3_600_000 });
  const confQ = useQuery({ queryKey: ['legal', 'confidentialite', locale], queryFn: () => signupApi.legalText('confidentialite', locale), staleTime: 3_600_000 });
  const countries: Country[] = countriesQ.data?.data ?? [];
  const country = countries.find((c) => c.country === f.country) ?? (countries.length === 1 ? countries[0] : undefined);

  const plansQ = useQuery({
    queryKey: ['plans', country?.country],
    queryFn: () => api.plans(country?.country),
    enabled: !!country,
    staleTime: 3_600_000,
  });
  const formuleName = formule ? listOf(plansQ.data ?? []).find((p) => p.code === formule)?.name : undefined;
  const hasTrial = !!plansQ.data && !Array.isArray(plansQ.data) && !!plansQ.data.trial;

  const register = useMutation({
    mutationFn: (body: RegisterRequest) => signupApi.register(body),
    onSuccess: (r) => {
      setBanner(null);
      setAccepted(r);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.rule === 'SIGNUP-CLOSED') {
        const sent = register.variables;
        setClosedAtSend({ name: sent?.full_name ?? f.name.trim(), phone: sent?.phone ?? f.phone.trim() });
        return;
      }
      const p = signupErrorText(e);
      if (p.newId) requestId.current = null;
      if (p.wait) startWait(p.wait);
      if (p.field) {
        setErrors({ [p.field]: p.text });
        document.getElementById(fieldId(p.field))?.focus();
      } else setBanner({ text: p.text, limit: p.limit });
    },
  });

  const loading = countriesQ.isLoading || cguQ.isLoading || confQ.isLoading;
  const loadFailed = countriesQ.isError || cguQ.isError || confQ.isError;
  const ready = !!cguQ.data && !!confQ.data && countries.length > 0;

  function set<K extends keyof SignupForm>(k: K, v: SignupForm[K]) {
    setF((x) => ({ ...x, [k]: v }));
    setErrors((e) => ({ ...e, [k]: undefined }));
    if (register.isError) register.reset();
    setBanner(null);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (wait > 0 || !cguQ.data || !confQ.data) return;
    const errs: Partial<Record<FieldName, string>> = {};
    const phone = country ? composePhone(country, f.phone) : null;
    if (!country) errs.country = t('signup.phone.country');
    else if (!phone) errs.phone = t('signup.phone.bad');
    const email = f.email.trim().toLowerCase();
    if (!EMAIL.test(email) || email.length > 254) errs.email = t('signup.email.bad');
    const pw = checkPasswordLength(f.password);
    if (pw) errs.password = t(pw === 'too_short' ? 'signup.password.too_short' : 'signup.password.too_long');
    if (!f.cgu) errs.cgu = t('signup.consent.cgu.bad');
    setErrors(errs);
    const first = (['country', 'phone', 'email', 'password', 'cgu'] as const).find((k) => errs[k]);
    if (first || !phone) {
      setBanner(first ? { text: t('signup.err.summary') } : null);
      if (first) document.getElementById(fieldId(first))?.focus();
      return;
    }
    setBanner(null);
    // Meme corps : meme UUID (relance reseau sans doublon) ; un champ change : nouvel UUID.
    const fp = JSON.stringify({ ...f, phone });
    if (!requestId.current || requestId.current.fp !== fp) requestId.current = { id: newUuid(), fp };
    register.mutate(buildBody(requestId.current.id, f, phone, { cgu: cguQ.data.version, confidentialite: confQ.data.version }, locale));
  }

  // Inscription fermee (GET /countries : signup_open = false) ou refusee a l'envoi : pas de formulaire d'inscription, le rappel a la place.
  if (closedAtSend || countriesQ.data?.signup_open === false) {
    return (
      <SiteCardPage done>
        <h1 className="signup-title" ref={title} tabIndex={-1}>
          {t('signup.closed.title')}
        </h1>
        <p className="signup-p" role="status">
          {t('signup.closed')}
        </p>
        {closedAtSend?.name && <p className="sf-hint">{t('signup.closed.for', { name: closedAtSend.name })}</p>}
        <LeadForm source="site_inscription" initialPhone={closedAtSend?.phone ?? ''} name={closedAtSend?.name || undefined} />
        <p className="signup-sub">
          {t('signup.have')} <Link to="/connexion">{t('signup.login')}</Link>
        </p>
      </SiteCardPage>
    );
  }

  if (accepted) {
    return (
      <SiteCardPage>
        <MailSent
          email={f.email.trim().toLowerCase()}
          accepted={accepted}
          onEdit={() => {
            setAccepted(null);
            setTimeout(() => title.current?.focus(), 0);
          }}
        />
      </SiteCardPage>
    );
  }

  return (
    <SiteCardPage>
      <h1 className="signup-title" ref={title} tabIndex={-1}>
        {t('signup.title')}
      </h1>
      <p className="signup-p">{t('signup.lead')}</p>
      {formuleName && <p className="signup-note">{t('signup.formule', { plan: formuleName })}</p>}
      {hasTrial && <p className="signup-note">{t('signup.trial.note')}</p>}

      {loading && (
        <p className="signup-p" role="status" aria-busy="true">
          {t('signup.countries.loading')}
        </p>
      )}
      {!loading && loadFailed && (
        <div className="signup-banner" role="alert">
          <p>{countriesQ.isError ? t('signup.countries.error') : t('signup.legal.error')}</p>
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              if (countriesQ.isError) void countriesQ.refetch();
              if (cguQ.isError) void cguQ.refetch();
              if (confQ.isError) void confQ.refetch();
            }}
          >
            {t('signup.retry')}
          </button>
        </div>
      )}
      {!loading && !loadFailed && countries.length === 0 && (
        <p className="signup-note" role="status">
          {t('signup.countries.empty')}
        </p>
      )}

      {ready && (
        <form className="signup-form" onSubmit={submit} noValidate aria-label={t('signup.title')}>
          <Field id="su-country" label={t('signup.country')} error={errors.country}>
            <select
              id="su-country"
              value={country?.country ?? ''}
              onChange={(ev) => set('country', ev.target.value)}
              aria-invalid={!!errors.country}
              aria-describedby={describedBy('su-country', false, !!errors.country)}
              autoComplete="country"
            >
              {countries.length > 1 && <option value="">{t('signup.country.choose')}</option>}
              {countries.map((c) => (
                <option key={c.country} value={c.country}>
                  {c.name} (+{c.calling_code})
                </option>
              ))}
            </select>
          </Field>
          <Field
            id="su-phone"
            label={t('signup.phone')}
            hint={country?.national_example ? t('signup.phone.hint.example', { example: country.national_example }) : t('signup.phone.hint')}
            error={errors.phone}
          >
            <div className="sf-phone">
              {country && <span className="sf-prefix">+{country.calling_code}</span>}
              <input
                id="su-phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel-national"
                value={f.phone}
                onChange={(ev) => set('phone', ev.target.value)}
                aria-invalid={!!errors.phone}
                aria-describedby={describedBy('su-phone', true, !!errors.phone)}
              />
            </div>
          </Field>
          <Field id="su-name" label={t('signup.name')}>
            <input id="su-name" type="text" autoComplete="name" maxLength={120} value={f.name} onChange={(ev) => set('name', ev.target.value)} />
          </Field>
          <Field id="su-email" label={t('signup.email')} hint={t('signup.email.hint')} error={errors.email}>
            <input
              id="su-email"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={254}
              value={f.email}
              onChange={(ev) => set('email', ev.target.value)}
              aria-invalid={!!errors.email}
              aria-describedby={describedBy('su-email', true, !!errors.email)}
            />
          </Field>
          <Field id="su-password" label={t('signup.password')} hint={t('signup.password.rule')} error={errors.password}>
            <input
              id="su-password"
              type={shown ? 'text' : 'password'}
              autoComplete="new-password"
              maxLength={PASSWORD_MAX}
              value={f.password}
              onChange={(ev) => set('password', ev.target.value)}
              aria-invalid={!!errors.password}
              aria-describedby={describedBy('su-password', true, !!errors.password)}
            />
            <button type="button" className="link-btn" aria-pressed={shown} onClick={() => setShown((v) => !v)}>
              {t('signup.password.show')}
            </button>
          </Field>

          <fieldset className="signup-consents">
            <legend>{t('signup.consents')}</legend>
            <p className="sf-hint">{t('signup.consent.optional')}</p>
            <div className="sc">
              <input
                id="su-cgu"
                type="checkbox"
                checked={f.cgu}
                onChange={(ev) => set('cgu', ev.target.checked)}
                aria-invalid={!!errors.cgu}
                aria-describedby={errors.cgu ? 'su-cgu-err' : undefined}
              />
              <label htmlFor="su-cgu">{t('signup.consent.cgu')}</label>
              {errors.cgu && (
                <span id="su-cgu-err" className="sf-err">
                  {errors.cgu}
                </span>
              )}
            </div>
            {cguQ.data?.summary && <p className="sf-hint signup-summary">{cguQ.data.summary}</p>}
            {cguQ.data && <LegalRead text={cguQ.data} />}
            {confQ.data && <LegalRead text={confQ.data} />}
            <div className="sc">
              <input id="su-sms" type="checkbox" checked={f.sms} onChange={(ev) => set('sms', ev.target.checked)} />
              <label htmlFor="su-sms">{t('signup.consent.sms')}</label>
            </div>
            <div className="sc">
              <input id="su-wa" type="checkbox" checked={f.whatsapp} onChange={(ev) => set('whatsapp', ev.target.checked)} />
              <label htmlFor="su-wa">{t('signup.consent.whatsapp')}</label>
            </div>
            <div className="sc">
              <input id="su-surv" type="checkbox" checked={f.surveillance} onChange={(ev) => set('surveillance', ev.target.checked)} />
              <label htmlFor="su-surv">{t('signup.consent.surveillance')}</label>
            </div>
          </fieldset>

          {banner && (
            <p className="signup-banner" role="alert">
              {bannerText(banner, wait)}
            </p>
          )}
          <div className="signup-actions">
            <button type="submit" className="pill pill-lime signup-btn" disabled={register.isPending || wait > 0}>
              {register.isPending ? t('signup.sending') : t('signup.submit')}
            </button>
          </div>
          <p className="signup-sub">
            {t('signup.have')} <Link to="/connexion">{t('signup.login')}</Link>
          </p>
        </form>
      )}
    </SiteCardPage>
  );
}

/** Message de la banniere : pour une limite, il suit le decompte et garde le type (limite ou service charge) quand il est ecoule. */
function bannerText(b: { text: string; limit?: 'rate' | 'busy' }, wait: number): string {
  if (!b.limit) return b.text;
  return wait > 0 ? t(`signup.err.${b.limit}`, { d: waitText(wait) }) : t(`signup.err.${b.limit}.nowait`);
}

function fieldId(f: FieldName): string {
  return f === 'cgu' ? 'su-cgu' : `su-${f}`;
}
