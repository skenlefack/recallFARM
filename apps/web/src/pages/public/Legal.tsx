import { useMemo, useState } from 'react';
import '../../styles/signup.css';
import '../../styles/legal.css';
import { ensureLegalTexts } from '../../lib/i18n-legal';
import { parseBlocks, plainInline, renderBlocks } from '../../lib/legalMarkdown';
import { LEGAL_PUBLISHED_ON, preparedLegalText, type LegalKind, type LegalLang } from '../../lib/legalText';
import { getLocale, tIn } from '../../lib/i18n';
import { SiteFooter, SiteHeader, useDocumentTitle } from './SiteChrome';

/**
 * Pages publiques /conditions et /confidentialite : projet de textes (docs/legal) publie avant la relecture du juriste
 * (decision du PO, README §6.2 bis). Bandeau « version provisoire » et date de mise en ligne en haut ; AUCUNE case a cocher ni
 * aucun consentement lie a ces pages (elles ne passent pas par les versions de consentement de GET /v1/legal/texts).
 */
ensureLegalTexts();

function formatDate(iso: string, lang: LegalLang): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Intl.DateTimeFormat(lang, { dateStyle: 'long' }).format(new Date(y, m - 1, d, 12));
}

export function LegalPage({ kind }: { kind: LegalKind }) {
  const [lang, setLang] = useState<LegalLang>(() => (getLocale() === 'en' ? 'en' : 'fr'));
  const tx = (key: string, vars?: Record<string, string>) => tIn(lang, `legal.${key}`, vars);
  useDocumentTitle(tx(`title.${kind}`));
  const { title, blocks, toc } = useMemo(() => {
    const md = preparedLegalText(kind, lang);
    const parsed = parseBlocks(md);
    return { title: plainInline(parsed.headings.find((h) => h.level === 1)?.text ?? ''), blocks: parsed.blocks, toc: parsed.headings.filter((h) => h.level === 2) };
  }, [kind, lang]);

  return (
    <div className="site">
      <a href="#main" className="skip-link">
        {tx('skip')}
      </a>
      <SiteHeader />
      <main id="main" className="signup-main on-light">
        <div className="wrap legal-wrap">
          <article className="signup-card legal-card" lang={lang}>
            <p className="legal-banner" role="note">
              <strong>{tx('banner')}</strong> · {tx('online', { date: formatDate(LEGAL_PUBLISHED_ON, lang) })}
            </p>
            <div className="legal-lang" role="group" aria-label={tx('lang')}>
              <button type="button" aria-pressed={lang === 'fr'} lang="fr" onClick={() => setLang('fr')}>
                Français
              </button>
              <button type="button" aria-pressed={lang === 'en'} lang="en" onClick={() => setLang('en')}>
                English
              </button>
            </div>
            <h1 className="signup-title">{title}</h1>
            {toc.length > 0 && (
              <nav aria-label={tx('toc')} className="legal-toc">
                <h2 className="legal-toc-title">{tx('toc')}</h2>
                <ol>
                  {toc.map((h) => (
                    <li key={h.id}>
                      <a href={`#${h.id}`}>{plainInline(h.text).replace(/^\d+\.\s*/, '')}</a>
                    </li>
                  ))}
                </ol>
              </nav>
            )}
            <div className="legal-body">{renderBlocks(blocks)}</div>
          </article>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}

export function Conditions() {
  return <LegalPage kind="cgu" />;
}

export function Confidentialite() {
  return <LegalPage kind="confidentialite" />;
}
