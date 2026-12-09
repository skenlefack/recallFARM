import type { ReactNode } from 'react';
import '../../styles/signup.css';
import { t } from '../../lib/i18n';
import { ensureSignupTexts } from '../../lib/i18n-signup';
import { SiteFooter, SiteHeader } from './SiteChrome';

ensureSignupTexts();

/** Cadre des pages de compte du site (inscription, confirmation, connexion, mot de passe oublie) : en-tete et pied du site, carte unique. */
export function SiteCardPage({ children, done = false, aside }: { children: ReactNode; done?: boolean; aside?: ReactNode }) {
  return (
    <div className="site">
      <a href="#main" className="skip-link">
        {t('common.skip')}
      </a>
      <SiteHeader />
      <main id="main" className="signup-main on-light">
        <div className={`wrap signup-wrap${aside ? ' login-split' : ''}`}>
          {aside}
          <div className={`signup-card${done ? ' signup-done' : ''}${aside ? ' login-card' : ''}`}>{children}</div>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
