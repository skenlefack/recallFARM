import { safeNext } from '../../lib/safeNext';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { ApiError } from '../../api/client';
import { api, type OtpChannel } from '../../api/endpoints';
import { LogoMark } from '../../components/Logo';
import { phone as fmtPhone } from '../../lib/format';
import { useDocumentTitle } from '../../pages/public/SiteChrome';
import { useAuth } from '../auth';
import { tl } from '../loginI18n';
import { useSessionState } from '../useSession';

const DEMO = [
  ['+237690000002', 'Aïcha Nana', 'Administratrice, Coop. avicole du Centre'],
  ['+237690000003', 'Jean-Marc', 'Référent paramétrage (studio)'],
  ['+237690000004', 'Dr Mbarga', 'Réviseur et publieur (studio)'],
];

export function normalizePhone(raw: string): string {
  const d = raw.replace(/[\s.()-]/g, '');
  if (d.startsWith('+')) return d;
  if (d.startsWith('00')) return '+' + d.slice(2);
  if (/^6\d{8}$/.test(d)) return '+237' + d;
  return d;
}

export default function Login() {
  useDocumentTitle(tl('login.title'));
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const navigate = useNavigate();
  const { signIn } = useAuth();
  const authed = useSessionState();
  const [step, setStep] = useState<'phone' | 'code'>('phone');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [devCode, setDevCode] = useState<string | null>(null);
  const [channel, setChannel] = useState<OtpChannel>('sms');
  const [wait, setWait] = useState(0);
  const [phoneErr, setPhoneErr] = useState<string | null>(null);
  const [resent, setResent] = useState(false);
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const req = useMutation({
    mutationFn: (v: { phone: string; channel: OtpChannel; again?: boolean }) => api.requestOtp(v.phone, v.channel),
    onMutate: () => setResent(false),
    onError: (e) => {
      // 429 : on bloque renvoi et bascule le temps indique par le serveur (60 s a defaut).
      if (e instanceof ApiError && e.code === 'RATE_LIMITED') setWait(Number(e.details?.retry_after_s) || 60);
    },
    onSuccess: (r, v) => {
      setChannel(v.channel);
      setResent(!!v.again);
      setDevCode(r.dev_code ?? null);
      setWait(r.retry_after_s ?? 30);
      setStep('code');
      setTimeout(() => codeRef.current?.focus(), 0);
    },
  });
  const verify = useMutation({
    mutationFn: () => api.verifyOtp(normalizePhone(phone), code.trim()),
    onSuccess: (r) => {
      signIn(r);
      const u = r.user;
      const studioOnly = !u.memberships?.length && u.platform_roles?.some((x) => x.startsWith('param_'));
      navigate(studioOnly && next === '/admin' ? '/admin/studio' : next, { replace: true });
    },
  });

  if (authed && !verify.isSuccess) return <Navigate to={next} replace />;

  function submitPhone(e: FormEvent) {
    e.preventDefault();
    const p = normalizePhone(phone);
    if (!/^\+\d{9,15}$/.test(p)) {
      req.reset();
      setPhoneErr(tl('login.phone.invalid'));
      return;
    }
    setPhoneErr(null);
    req.mutate({ phone: p, channel });
  }
  function submitCode(e: FormEvent) {
    e.preventDefault();
    if (!/^\d{4,8}$/.test(code.trim())) return;
    verify.mutate();
  }

  const waitText = (s: number) => (s > 60 ? tl('login.wait.min', { n: String(Math.ceil(s / 60)) }) : tl('login.wait.s', { n: String(s) }));
  const rateMsg = (e: unknown) => {
    if (!(e instanceof ApiError) || e.code !== 'RATE_LIMITED') return null;
    const s = Number(e.details?.retry_after_s);
    return tl('login.rate', { d: s > 0 ? waitText(s) : waitText(60) });
  };
  const reqErr = phoneErr ?? rateMsg(req.error) ?? (req.error instanceof ApiError ? (req.error.fields?.phone ?? req.error.message) : req.error ? tl('login.send.failed') : null);
  const codeErr = verify.error instanceof ApiError ? (verify.error.fields?.code ?? verify.error.message) : verify.error ? tl('login.verify.failed') : null;
  // Une seule alerte a la fois : l'erreur du code prime sur celle de la demande.
  const reqAlert = codeErr ? null : reqErr;
  const otherChannel: OtpChannel = channel === 'sms' ? 'email' : 'sms';
  const switchLabel = tl(channel === 'sms' ? 'login.switch.toEmail' : 'login.switch.toSms');

  return (
    <div className="login">
      <aside className="login-side" aria-hidden="true">
        <div className="login-brand">
          <LogoMark size={34} />
          <span>RecallFarm</span>
        </div>
        <div className="login-pitch">
          <p className="login-kicker">{tl('login.kicker')}</p>
          <p className="login-big">{tl('login.pitch')}</p>
        </div>
        <svg className="login-rings" viewBox="0 0 400 400">
          <circle cx="200" cy="200" r="190" fill="none" stroke="rgba(255,255,255,0.18)" />
          <circle cx="200" cy="200" r="130" fill="none" stroke="rgba(255,255,255,0.22)" strokeDasharray="2 6" />
          <circle cx="200" cy="200" r="70" fill="none" stroke="rgba(200,241,105,0.6)" />
          <circle cx="200" cy="200" r="10" fill="#C8F169" />
        </svg>
      </aside>
      <main className="login-main">
        <div className="login-card">
          <Link to="/" className="login-back">
            {tl('login.back')}
          </Link>
          <h1>{tl('login.heading')}</h1>
          <p className="sr-only" role="status" aria-live="polite">
            {step === 'code' && resent ? tl('login.resent') : ''}
          </p>
          {params.get('expired') && step === 'phone' && (
            <p className="notice notice-warn" role="status">
              {tl('login.expired')}
            </p>
          )}
          {step === 'phone' ? (
            <form onSubmit={submitPhone} noValidate className="stack">
              <p className="muted">{tl('login.intro')}</p>
              <div className="field">
                <label htmlFor="login-phone">{tl('login.phone.label')}</label>
                <input
                  id="login-phone"
                  className="input input-lg"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="+237 6 90 00 00 02"
                  value={phone}
                  onChange={(e) => (setPhone(e.target.value), setWait(0))}
                  aria-invalid={!!reqErr}
                  aria-describedby={reqErr ? 'login-phone-err' : undefined}
                  autoFocus
                />
                {reqErr && (
                  <span id="login-phone-err" className="field-err" role="alert">
                    {reqErr}
                  </span>
                )}
              </div>
              <fieldset className="login-channel">
                <legend>{tl('login.channel.legend')}</legend>
                {(['sms', 'email'] as const).map((c) => (
                  <label key={c} className="login-channel-opt">
                    <input type="radio" name="login-channel" value={c} checked={channel === c} onChange={() => setChannel(c)} />
                    <span>{tl(c === 'sms' ? 'login.channel.sms' : 'login.channel.email')}</span>
                  </label>
                ))}
              </fieldset>
              <button type="submit" className="btn btn-primary btn-lg" disabled={req.isPending || wait > 0}>
                {req.isPending ? tl('login.sending') : wait > 0 ? tl('login.submit.in', { d: waitText(wait) }) : tl('login.submit')}
              </button>
              {import.meta.env.VITE_MOCK === '1' && (
                <div className="demo-accounts">
                  <p className="muted small">Comptes de démonstration</p>
                  {DEMO.map(([p, n, r]) => (
                    <button key={p} type="button" className="demo-acc" onClick={() => setPhone(fmtPhone(p))}>
                      <b>{n}</b>
                      <span>{r}</span>
                      <span className="mono">{fmtPhone(p)}</span>
                    </button>
                  ))}
                </div>
              )}
            </form>
          ) : (
            <form onSubmit={submitCode} noValidate className="stack">
              <p className="muted">
                <span id="login-sent">{channel === 'email' ? tl('login.sent.email') : tl('login.sent.sms', { phone: fmtPhone(normalizePhone(phone)) })}</span>{' '}
                <button type="button" className="link-btn" onClick={() => (setStep('phone'), setCode(''), verify.reset(), req.reset())}>
                  {tl('login.edit')}
                </button>
              </p>
              {devCode && (
                <p className="notice notice-info" role="status">
                  {tl('login.dev')} <b className="mono">{devCode}</b>.
                </p>
              )}
              <div className="field">
                <label htmlFor="login-code">{tl(channel === 'sms' ? 'login.code.sms' : 'login.code.email')}</label>
                <input
                  ref={codeRef}
                  id="login-code"
                  className="input input-lg input-code mono"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]*"
                  maxLength={8}
                  placeholder="••••••"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                  aria-invalid={!!codeErr}
                  aria-describedby={codeErr ? 'login-sent login-code-err' : 'login-sent'}
                />
                {codeErr && (
                  <span id="login-code-err" className="field-err" role="alert">
                    {codeErr}
                  </span>
                )}
              </div>
              <button type="submit" className="btn btn-primary btn-lg" disabled={verify.isPending || code.length < 4}>
                {verify.isPending ? tl('login.verifying') : tl('login.verify')}
              </button>
              <button type="button" className="link-btn" disabled={wait > 0 || req.isPending} onClick={() => req.mutate({ phone: normalizePhone(phone), channel, again: true })}>
                {wait > 0 ? tl('login.resend.in', { d: waitText(wait) }) : tl('login.resend')}
              </button>
              <button
                type="button"
                className="link-btn"
                disabled={wait > 0 || req.isPending}
                onClick={() => req.mutate({ phone: normalizePhone(phone), channel: otherChannel, again: true })}
              >
                {wait > 0 ? tl('login.switch.in', { label: switchLabel, d: waitText(wait) }) : switchLabel}
              </button>
              {reqAlert && (
                <span className="field-err" role="alert">
                  {reqAlert}
                </span>
              )}
            </form>
          )}
        </div>
      </main>
    </div>
  );
}
