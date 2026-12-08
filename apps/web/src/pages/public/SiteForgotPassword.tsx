import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ApiError } from '../../api/client';
import { api } from '../../api/endpoints';
import { tl, waitText } from '../../lib/authI18n';
import { devLinkHref } from '../../lib/devLink';
import { t } from '../../lib/i18n';
import { ensureSignupTexts } from '../../lib/i18n-signup';
import { parseIdentifier } from '../../lib/identifier';
import { rateLimit } from '../../lib/rateLimit';
import { rememberResetOrigin } from '../../lib/resetOrigin';
import { useCountdown } from '../../lib/useCountdown';
import { SiteCardPage } from './SiteCard';
import { useDocumentTitle } from './SiteChrome';

ensureSignupTexts();

/**
 * « Mot de passe oublie » du site (/mot-de-passe-oublie), au style du site public (Q-WEB-MDP-05) : meme API et meme message
 * neutre que la console, retour a /connexion (et apres la reinitialisation, grace a resetOrigin).
 */
export default function SiteForgotPassword() {
  useDocumentTitle(tl('forgot.title'));
  const [identifier, setIdentifier] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [sent, setSent] = useState(false);
  const [devLink, setDevLink] = useState<string | null>(null);
  const [wait, startWait] = useCountdown();

  const forgot = useMutation({
    mutationFn: (id: string) => api.forgotPassword(id),
    onSuccess: (r) => {
      rememberResetOrigin('site');
      setSent(true);
      setDevLink(devLinkHref(r.dev_link));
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
      document.getElementById('sf-id')?.focus();
      return;
    }
    setInvalid(false);
    forgot.mutate(id.value);
  }

  const rl = rateLimit(forgot.error);
  const err = invalid
    ? tl('login.identifier.invalid')
    : rl
      ? wait > 0
        ? tl('forgot.error.rate', { d: waitText(wait) })
        : null
      : forgot.error instanceof ApiError && forgot.error.status === 422
        ? tl('forgot.error.form')
        : forgot.error
          ? tl('forgot.error.generic')
          : null;

  return (
    <SiteCardPage>
      <h1 className="signup-title">{tl('forgot.heading')}</h1>
      <p className="signup-p" id="sf-intro">
        {tl('forgot.intro')}
      </p>
      <form onSubmit={submit} noValidate className="signup-form" aria-label={tl('forgot.heading')}>
        <div className={`sf${invalid ? ' has-err' : ''}`}>
          <label htmlFor="sf-id">{tl('login.identifier.label')}</label>
          <input
            id="sf-id"
            type="text"
            inputMode="email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={tl('login.identifier.placeholder')}
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            aria-invalid={invalid}
            aria-describedby="sf-intro"
            autoFocus
          />
        </div>
        {err && (
          <p className="signup-banner" role="alert">
            {err}
          </p>
        )}
        <p role="status" className={sent ? 'signup-ok' : 'sr-only'}>
          {sent ? tl('forgot.sent') : ''}
        </p>
        {sent && wait > 0 && <p className="sf-hint">{tl('forgot.again.in', { d: waitText(wait) })}</p>}
        {devLink && (
          <p className="signup-dev">
            {tl('forgot.dev')} : <a href={devLink}>{devLink.split('#')[0]}</a>
          </p>
        )}
        <div className="signup-actions">
          <button type="submit" className="pill pill-lime signup-btn" disabled={forgot.isPending || wait > 0}>
            {forgot.isPending ? tl('forgot.sending') : wait > 0 ? tl('forgot.submit.in', { d: waitText(wait) }) : tl('forgot.submit')}
          </button>
        </div>
        <p className="signup-sub">
          <Link to="/connexion" className="link-btn">
            {t('site.forgot.back')}
          </Link>
        </p>
      </form>
    </SiteCardPage>
  );
}
