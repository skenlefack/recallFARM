import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { LogoMark } from './Logo';
import { tl } from '../lib/authI18n';

/** Cadre commun de la connexion, de « Mot de passe oublie » et de la reinitialisation (maquette de connexion). */
export function AuthShell({ heading, children, kicker, pitch }: { heading: string; children: ReactNode; kicker?: string; pitch?: string }) {
  return (
    <div className="login">
      <aside className="login-side" aria-hidden="true">
        <div className="login-brand">
          <LogoMark size={34} />
          <span>RecallFarm</span>
        </div>
        <div className="login-pitch">
          <p className="login-kicker">{kicker ?? tl('login.kicker')}</p>
          <p className="login-big">{pitch ?? tl('login.pitch')}</p>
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
          <h1>{heading}</h1>
          {children}
        </div>
      </main>
    </div>
  );
}

/** Bouton afficher/masquer accessible (aria-pressed, libelle constant). */
export function PasswordToggle({ shown, onToggle, label }: { shown: boolean; onToggle: () => void; label: string }) {
  return (
    <button type="button" className="link-btn pw-toggle" aria-pressed={shown} onClick={onToggle}>
      {label}
    </button>
  );
}
