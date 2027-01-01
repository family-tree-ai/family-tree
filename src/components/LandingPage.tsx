import type { ReactNode } from 'react';
import { useLang } from '../lib/LangContext';
import { supportMailto } from '../lib/config';
import { usePwaInstall } from '../lib/pwa';

interface Props {
  langSelect: ReactNode;
  onSignIn: () => void;
  onStartTree: () => void;
  onSampleTree: () => void;
}

export function LandingPage({ langSelect, onSignIn, onStartTree, onSampleTree }: Props) {
  const { t } = useLang();
  const { canInstall, promptInstall } = usePwaInstall();

  return (
    <div className="landing-page">
      <header className="landing-header">
        <div className="landing-brand">
          <img src={`${import.meta.env.BASE_URL}logo-64.png`} alt="" width={34} height={34} />
          <b>{t('appTitle')}</b>
        </div>
        <nav className="landing-nav" aria-label="Main">
          <a href="#how-it-works">{t('landingNavHow')}</a>
          <a href="#research">{t('landingNavResearch')}</a>
          <a href="#free">{t('landingNavFree')}</a>
          <a href="#privacy">{t('landingNavPrivacy')}</a>
        </nav>
        <div className="landing-header-actions">
          {langSelect}
          {canInstall && (
            <button type="button" className="btn tonal small" onClick={() => void promptInstall()}>
              {t('pwaInstallBtn')}
            </button>
          )}
          <button type="button" className="btn ghost small" onClick={onSignIn}>
            {t('signIn')}
          </button>
          <button type="button" className="btn primary small" onClick={onStartTree}>
            {t('landingStartTree')}
          </button>
        </div>
      </header>

      <main className="landing-main">
        {/* Hero */}
        <section className="landing-hero">
          <h1>{t('landingHeroTitle')}</h1>
          <p className="muted landing-hero-sub">{t('landingHeroSub')}</p>
          <div className="landing-cta-row">
            <button type="button" className="btn primary" onClick={onStartTree}>
              {t('landingStartFree')}
            </button>
            <button type="button" className="btn tonal" onClick={onSampleTree}>
              {t('landingSeeSample')}
            </button>
          </div>
          <div className="landing-trust-pills">
            <span className="trust-pill">✓ {t('landingTrustLiving')}</span>
            <span className="trust-pill">✓ {t('landingTrustSourced')}</span>
            <span className="trust-pill">✓ {t('landingTrustBackup')}</span>
          </div>

          {/* Visual Cross-Tree Connection Diagram */}
          <div className="landing-diagram" aria-hidden="true">
            <svg viewBox="0 0 640 160" width="100%" height="150">
              <rect x="20" y="20" width="210" height="120" rx="14" fill="var(--surface)" stroke="var(--line)" />
              <text x="125" y="44" textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--ink)">Rivera Tree</text>
              <rect x="42" y="60" width="166" height="28" rx="8" fill="color-mix(in srgb, var(--accent) 14%, var(--surface))" stroke="var(--accent)" />
              <text x="125" y="79" textAnchor="middle" fontSize="11" fill="var(--ink)">Mateo Rivera (1898–1974)</text>
              <rect x="60" y="98" width="130" height="26" rx="8" fill="var(--bg)" stroke="var(--line)" />
              <text x="125" y="115" textAnchor="middle" fontSize="10" fill="var(--ink-2)">Living family (hidden)</text>

              <line x1="230" y1="74" x2="410" y2="74" stroke="var(--accent)" strokeWidth="2" strokeDasharray="6 4" />
              <rect x="262" y="58" width="116" height="32" rx="16" fill="var(--accent)" />
              <text x="320" y="78" textAnchor="middle" fontSize="11" fontWeight="600" fill="var(--accent-ink)">Mutual consent</text>

              <rect x="410" y="20" width="210" height="120" rx="14" fill="var(--surface)" stroke="var(--line)" />
              <text x="515" y="44" textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--ink)">Morales Tree</text>
              <rect x="432" y="60" width="166" height="28" rx="8" fill="color-mix(in srgb, var(--accent) 14%, var(--surface))" stroke="var(--accent)" />
              <text x="515" y="79" textAnchor="middle" fontSize="11" fill="var(--ink)">Mateo Rivera (1898–1974)</text>
              <rect x="450" y="98" width="130" height="26" rx="8" fill="var(--bg)" stroke="var(--line)" />
              <text x="515" y="115" textAnchor="middle" fontSize="10" fill="var(--ink-2)">Living family (hidden)</text>
            </svg>
          </div>
        </section>

        {/* 4-Step Overview */}
        <section id="how-it-works" className="landing-section">
          <div className="landing-steps-grid">
            <article className="landing-card">
              <span className="step-num">1</span>
              <h3>{t('landingStep1Title')}</h3>
              <p className="muted small">{t('landingStep1Body')}</p>
            </article>
            <article className="landing-card">
              <span className="step-num">2</span>
              <h3>{t('landingStep2Title')}</h3>
              <p className="muted small">{t('landingStep2Body')}</p>
            </article>
            <article className="landing-card">
              <span className="step-num">3</span>
              <h3>{t('landingStep3Title')}</h3>
              <p className="muted small">{t('landingStep3Body')}</p>
            </article>
            <article className="landing-card">
              <span className="step-num">4</span>
              <h3>{t('landingStep4Title')}</h3>
              <p className="muted small">{t('landingStep4Body')}</p>
            </article>
          </div>
        </section>

        {/* Sourced Finding Proof Preview */}
        <section id="research" className="landing-section">
          <div className="landing-proof-card">
            <div className="ai-key-card-head">
              <b>Mateo Rivera — {t('born')}</b>
              <span className="sev-pill sev-agreed">94% · 2 models agree</span>
            </div>
            <p style={{ margin: '8px 0 4px' }}><b>Alfama, Lisbon, Portugal · 12 Apr 1898</b></p>
            <blockquote className="landing-quote">
              “Mateo Rivera, age 25, cartographer, born Alfama, Lisbon, arrived Buenos Aires 14 May 1923.”
            </blockquote>
            <p className="muted small" style={{ margin: 0 }}>
              Source: Sample Port Arrival Ledger, 1923 · Reviewed and approved by a human before entering the tree.
            </p>
          </div>
        </section>

        {/* 3-Role Privacy Summary */}
        <section id="privacy" className="landing-section">
          <div className="privacy-explainer-grid">
            <div className="landing-card">
              <b>{t('privacyCardDeceasedTitle')}</b>
              <p className="muted small">{t('privacyCardDeceasedBody')}</p>
            </div>
            <div className="landing-card">
              <b>{t('privacyCardLivingTitle')}</b>
              <p className="muted small">{t('privacyCardLivingBody')}</p>
            </div>
          </div>
          <div className="landing-roles-strip">
            <span className="role-chip">{t('treeRole_viewer')}</span>
            <span className="role-chip">{t('treeRole_editor')}</span>
            <span className="role-chip">{t('treeRole_owner')}</span>
          </div>
        </section>

        {/* Free / BYOK Section */}
        <section id="free" className="landing-section landing-free-box">
          <h2>{t('landingFreeTitle')}</h2>
          <p className="muted">{t('landingFreeBody')}</p>
          <button type="button" className="btn primary" onClick={onStartTree}>
            {t('landingStartFree')}
          </button>
        </section>
      </main>

      <footer className="landing-footer">
        <a href={`${import.meta.env.BASE_URL}privacy.html`} target="_blank" rel="noreferrer">{t('privacyReadPolicy')}</a>
        <span>·</span>
        <a href={`${import.meta.env.BASE_URL}terms.html`} target="_blank" rel="noreferrer">{t('privacyReadTerms')}</a>
        <span>·</span>
        <a href={supportMailto('My Family Tree — Support')}>{t('landingSupportEmail')}</a>
      </footer>
    </div>
  );
}
