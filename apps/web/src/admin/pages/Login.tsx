import { safeNext } from '../../lib/safeNext';
import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { ApiError } from '../../api/client';
import { api } from '../../api/endpoints';
import { parseIdentifier } from '../../lib/identifier';
import { PASSWORD_MAX } from '../../lib/passwordPolicy';
import { rateLimit } from '../../lib/rateLimit';
import { useCountdown } from '../../lib/useCountdown';
import { DEMO_PASSWORD } from '../../mocks/demo';
import { useDocumentTitle } from '../../pages/public/SiteChrome';
import { useAuth } from '../auth';
import { tl, waitText, type LoginKey } from '../../lib/authI18n';
import { useSessionState } from '../useSession';
import { AuthShell, PasswordToggle } from '../../components/AuthShell';

const DEMO = [
  ['+237690000002', 'Aïcha Nana', 'Administratrice, Coop. avicole du Centre'],
  ['+237690000003', 'Jean-Marc', 'Référent paramétrage (studio)'],
  ['+237690000004', 'Dr Mbarga', 'Réviseur et publieur (studio)'],
];

/**
 * Ancienne normalisation, gardee pour l'invitation de membres et l'abonnement (Users, Subscriptions).
 * ATTENTION : elle complete un numero local « 6xxxxxxxx » par +237, un pays en dur. La connexion ne l'utilise plus
 * (voir lib/identifier.ts) ; a remplacer par une composition depuis GET /v1/countries (question Q-WEB-MDP-01).
 */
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
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [shown, setShown] = useState(false);
  const [localErr, setLocalErr] = useState<{ field: 'identifier' | 'password'; key: LoginKey } | null>(null);
  const [wait, startWait] = useCountdown();
  const [busy, setBusy] = useState(false);

  const login = useMutation({
    mutationFn: (v: { identifier: string; password: string }) => api.login(v.identifier, v.password),
    onError: (e) => {
      const r = rateLimit(e);
      setBusy(!!r?.busy);
      if (r) startWait(r.seconds);
    },
    onSuccess: (r) => {
      signIn(r);
      const u = r.user;
      const studioOnly = !u.memberships?.length && u.platform_roles?.some((x) => x.startsWith('param_'));
      navigate(studioOnly && next === '/admin' ? '/admin/studio' : next, { replace: true });
    },
  });

  if (authed && !login.isSuccess) return <Navigate to={next} replace />;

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
    login.mutate({ identifier: id.value, password });
  }

  /** Message de l'erreur serveur : 401 unique et neutre ; 403 seulement apres un mot de passe juste ; 429 avec attente. */
  function serverError(): string | null {
    const e = login.error;
    if (!e) return null;
    const r = rateLimit(e);
    // Fin de l'attente : le message disparait avec le blocage.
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
    <AuthShell heading={tl('login.heading')}>
      {params.get('expired') && (
        <p className="notice notice-warn" role="status">
          {tl('login.expired')}
        </p>
      )}
      {params.get('reset') && (
        <p className="notice notice-ok" role="status">
          {tl('login.reset.done')}
        </p>
      )}
      <form onSubmit={submit} noValidate className="stack">
        <div className="field">
          <label htmlFor="login-id">{tl('login.identifier.label')}</label>
          <input
            id="login-id"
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
              // Limite par identifiant : un autre identifiant repart a zero ; la file pleine (AUTH-BUSY) concerne tout le service.
              if (!busy) startWait(0);
            }}
            aria-invalid={!!idErr}
            aria-describedby={idErr ? 'login-id-hint login-id-err' : 'login-id-hint'}
            autoFocus
          />
          <span id="login-id-hint" className="muted small">
            {tl('login.identifier.hint')}
          </span>
          {idErr && (
            <span id="login-id-err" className="field-err" role="alert">
              {idErr}
            </span>
          )}
        </div>
        <div className="field">
          <label htmlFor="login-pw">{tl('login.password.label')}</label>
          <input
            id="login-pw"
            className="input input-lg"
            type={shown ? 'text' : 'password'}
            autoComplete="current-password"
            maxLength={PASSWORD_MAX}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={!!pwErr}
            aria-describedby={pwErr ? 'login-pw-err' : undefined}
          />
          <PasswordToggle shown={shown} onToggle={() => setShown((v) => !v)} label={tl('login.password.show')} />
          {pwErr && (
            <span id="login-pw-err" className="field-err" role="alert">
              {pwErr}
            </span>
          )}
        </div>
        {srvErr && (
          <p className="form-error" role="alert">
            {srvErr}
          </p>
        )}
        <button type="submit" className="btn btn-primary btn-lg" disabled={login.isPending || wait > 0}>
          {login.isPending ? tl('login.submitting') : wait > 0 ? tl('login.submit.in', { d: waitText(wait) }) : tl('login.submit')}
        </button>
        {/* Jamais desactive : la reinitialisation efface les compteurs, le titulaire a toujours une sortie. */}
        <Link to="/admin/mot-de-passe-oublie" className="link-btn">
          {tl('login.forgot')}
        </Link>
        {import.meta.env.VITE_MOCK === '1' && (
          <div className="demo-accounts">
            <p className="muted small">{tl('login.demo', { pw: DEMO_PASSWORD })}</p>
            {DEMO.map(([p, n, r]) => (
              <button
                key={p}
                type="button"
                className="demo-acc"
                onClick={() => {
                  setIdentifier(p);
                  setPassword(DEMO_PASSWORD);
                }}
              >
                <b>{n}</b>
                <span>{r}</span>
                <span className="mono">{p}</span>
              </button>
            ))}
          </div>
        )}
      </form>
    </AuthShell>
  );
}
