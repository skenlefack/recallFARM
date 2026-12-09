import '../../styles/signup.css';
import '../../styles/legal.css';
import { t } from '../../lib/i18n';
import { ensurePartnersTexts } from '../../lib/i18n-partners';
import { ensureSignupTexts } from '../../lib/i18n-signup';
import { LeadForm } from './Home';
import { SiteFooter, SiteHeader, useDocumentTitle } from './SiteChrome';

ensurePartnersTexts();
ensureSignupTexts();

const WHO = ['coop', 'vet', 'gov', 'iot', 'pay'] as const;

/** Page « Devenir partenaire » : qui, quoi, ce que RecallFarm apporte, puis le formulaire de contact (motif « site_partenaires »). */
export default function Partners() {
  useDocumentTitle(t('partners.doc'));
  return (
    <div className="site">
      <a href="#main" className="skip-link">
        {t('common.skip')}
      </a>
      <SiteHeader />
      <main id="main" className="signup-main on-light">
        <div className="wrap legal-wrap">
          <article className="signup-card legal-card">
            <h1 className="signup-title">{t('partners.title')}</h1>
            <p className="signup-p">{t('partners.lead')}</p>
            <div className="legal-body">
              <h2>{t('partners.who')}</h2>
              {WHO.map((k) => (
                <section key={k} aria-labelledby={`pw-${k}`}>
                  <h3 id={`pw-${k}`}>{t(`partners.who.${k}.title`)}</h3>
                  <p>{t(`partners.who.${k}`)}</p>
                </section>
              ))}
              <h2>{t('partners.together')}</h2>
              <p>{t('partners.together.body')}</p>
              <h2>{t('partners.brings')}</h2>
              <ul>
                {[1, 2, 3, 4].map((n) => (
                  <li key={n}>{t(`partners.brings.${n}`)}</li>
                ))}
              </ul>
              <h2 id="contact">{t('partners.contact')}</h2>
              <p>{t('partners.contact.body')}</p>
            </div>
            <div className="partners-lead">
              <LeadForm source="site_partenaires" />
            </div>
          </article>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
