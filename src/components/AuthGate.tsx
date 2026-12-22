import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase, type InvitePreview, type Profile } from '../lib/supabase';
import { cloudStore, type RegisterForm } from '../data/cloudStore';
import { LANGS, isRtl, translate, type Lang, type MsgKey } from '../lib/i18n';
import { LangContext, useLang } from '../lib/LangContext';
import { parseJoinCodeFromHash } from '../lib/invites';
import { initialLang, prefs } from '../lib/prefs';
import { formatAbuseError } from '../lib/quotas';
import { isTurnstileEnabled, verifyTurnstileToken } from '../lib/turnstile';
import { TurnstileWidget } from './TurnstileWidget';

const OnboardingWizard = lazy(() => import('./OnboardingWizard').then((m) => ({ default: m.OnboardingWizard })));
const LandingPage = lazy(() => import('./LandingPage').then((m) => ({ default: m.LandingPage })));

export interface CloudSession {
  profile: Profile;
  sampleMode?: boolean;
  signOut: () => void;
  refreshProfile: () => Promise<void>;
  openRegister: () => void;
}

/**
 * Cloud mode entry: Google sign-in → (first time) "who are you?" → the app.
 */
export function AuthGate({ children }: { children: (cloud: CloudSession) => ReactNode }) {
  const [lang, setLang] = useState<Lang>(initialLang);
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [profile, setProfile] = useState<Profile | null | undefined>(undefined);
  const [registering, setRegistering] = useState(false);
  const [legacyClaim, setLegacyClaim] = useState(false);
  const [error, setError] = useState('');
  // "continue as guest": view only, no account; remembered until the visitor chooses to sign in
  const [guest, setGuest] = useState(() => prefs.get('guest') === '1');
  const [sampleMode, setSampleMode] = useState(false);
  const [showSignIn, setShowSignIn] = useState(() => Boolean(parseJoinCodeFromHash(location.hash)));
  const t = useMemo(() => (key: Parameters<typeof translate>[1], vars?: Record<string, string>) => translate(lang, key, vars), [lang]);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = isRtl(lang) ? 'rtl' : 'ltr';
    document.title = translate(lang, 'appTitle');
    prefs.set('lang', lang);
  }, [lang]);

  useEffect(() => {
    const sb = supabase!;
    sb.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: sub } = sb.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  // after Google sends the user back with ?code=…, tidy the address bar
  useEffect(() => {
    if (session && location.search.includes('code=')) history.replaceState(null, '', location.pathname + location.hash);
  }, [session]);

  const refreshProfile = async () => {
    // the profile row is created by a database trigger right after the first sign-in
    for (let i = 0; i < 5; i++) {
      try {
        const p = await cloudStore.myProfile();
        if (p) return setProfile(p);
      } catch (e) {
        setError(String(e));
      }
      await new Promise((r) => setTimeout(r, 600));
    }
    setProfile(null);
  };

  useEffect(() => {
    if (session) refreshProfile();
    else if (session === null) setProfile(undefined);
  }, [session?.user.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const signOut = async () => {
    await supabase!.auth.signOut();
    setProfile(undefined);
    setRegistering(false);
  };

  const langSelect = (
    <select className="lang" value={lang} onChange={(e) => setLang(e.target.value as Lang)} aria-label="Language">
      {LANGS.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
    </select>
  );

  let content: ReactNode;
  if (session === undefined || (session && profile === undefined)) {
    content = <div className="loading">…</div>;
  } else if (!session && sampleMode) {
    content = children({
      profile: GUEST_PROFILE,
      sampleMode: true,
      signOut: () => { setSampleMode(false); setShowSignIn(true); },
      refreshProfile: async () => undefined,
      openRegister: () => undefined,
    });
  } else if (!session && guest) {
    content = children({
      profile: GUEST_PROFILE,
      signOut: () => { prefs.set('guest', null); setGuest(false); setShowSignIn(true); },
      refreshProfile: async () => undefined,
      openRegister: () => undefined,
    });
  } else if (!session && !showSignIn) {
    content = (
      <Suspense fallback={<div className="loading">…</div>}>
        <LandingPage
          langSelect={langSelect}
          onSignIn={() => setShowSignIn(true)}
          onStartTree={() => setShowSignIn(true)}
          onSampleTree={() => setSampleMode(true)}
        />
      </Suspense>
    );
  } else if (!session) {
    content = (
      <SignIn
        langSelect={langSelect}
        onGuest={() => { prefs.set('guest', '1'); setGuest(true); }}
      />
    );
  } else if (!profile) {
    content = (
      <Screen langSelect={langSelect}>
        <p className="error">{error || t('loadFailed')}</p>
        <button className="btn" onClick={signOut}>{t('signOut')}</button>
      </Screen>
    );
  } else if (registering || (profile.role !== 'admin' && !profile.registered_at && !parseJoinCodeFromHash(location.hash))) {
    if (legacyClaim || registering) {
      content = (
        <Register
          langSelect={langSelect}
          profile={profile}
          onDone={async () => {
            await refreshProfile();
            setRegistering(false);
            setLegacyClaim(false);
          }}
          onSignOut={signOut}
        />
      );
    } else {
      const parts = (profile.display_name ?? '').trim().split(/\s+/).filter(Boolean);
      content = (
        <Suspense fallback={<div className="loading">…</div>}>
          <OnboardingWizard
            defaultFirstName={parts[0] ?? ''}
            defaultLastName={parts.slice(1).join(' ')}
            onCreated={async ({ treeId, startResearch }) => {
              cloudStore.setActiveTreeId(treeId);
              if (startResearch) sessionStorage.setItem('ft_open_research', '1');
              await refreshProfile();
            }}
            onLegacyClaim={() => setLegacyClaim(true)}
            onSignOut={signOut}
          />
        </Suspense>
      );
    }
  } else {
    content = children({ profile, signOut, refreshProfile, openRegister: () => setRegistering(true) });
  }

  return <LangContext.Provider value={{ lang, t }}>{content}</LangContext.Provider>;
}

const GUEST_PROFILE: Profile = {
  user_id: 'guest', email: null, display_name: null, avatar_url: null, role: 'guest',
  person_id: null, claim: null, attempts: 0, registered_at: null, created_at: '',
};

function Screen({ langSelect, children }: { langSelect: ReactNode; children: ReactNode }) {
  const { t } = useLang();
  return (
    <div className="auth-screen">
      <div className="auth-card">
        <div className="auth-lang">{langSelect}</div>
        <img className="auth-logo" src={`${import.meta.env.BASE_URL}logo-256.png`} alt="" />
        <h1>{t('appTitle')}</h1>
        {children}
      </div>
    </div>
  );
}

function SignIn({ langSelect, onGuest }: { langSelect: ReactNode; onGuest: () => void }) {
  const { t } = useLang();
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState('');
  const [magicSentTo, setMagicSentTo] = useState('');
  const [authError, setAuthError] = useState('');
  const [invitePreview, setInvitePreview] = useState<InvitePreview | null>(null);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileReset, setTurnstileReset] = useState(0);
  const hasInviteCode = Boolean(parseJoinCodeFromHash(location.hash));
  const turnstileAction = hasInviteCode ? 'invite_join' : 'magic_link';

  useEffect(() => {
    const code = parseJoinCodeFromHash(location.hash);
    if (!code) return;
    let cancelled = false;
    cloudStore
      .getInvitePreview(code)
      .then((res) => {
        if (!cancelled && res.valid) setInvitePreview(res);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const redirectTo = location.origin + location.pathname + (parseJoinCodeFromHash(location.hash) ? location.hash : '');

  const signInOAuth = async (provider: 'google' | 'apple') => {
    setBusy(true);
    setAuthError('');
    const { error } = await supabase!.auth.signInWithOAuth({
      provider,
      options: { redirectTo },
    });
    if (error) {
      setAuthError(error.message);
      setBusy(false);
    }
  };

  const signInMagicLink = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) return;
    setBusy(true);
    setAuthError('');
    try {
      if (isTurnstileEnabled()) {
        await verifyTurnstileToken(turnstileToken, turnstileAction);
      }
      const { error } = await supabase!.auth.signInWithOtp({
        email: trimmed,
        options: {
          emailRedirectTo: redirectTo,
          ...(turnstileToken ? { captchaToken: turnstileToken } : {}),
        },
      });
      if (error) {
        setAuthError(formatAbuseError(error, t));
      } else {
        setMagicSentTo(trimmed);
      }
    } catch (err) {
      setAuthError(formatAbuseError(err, t));
    } finally {
      setBusy(false);
      if (isTurnstileEnabled()) setTurnstileReset((n) => n + 1);
    }
  };

  const inviterName = invitePreview?.inviter_name || 'A family member';
  const inviterInitials = inviterName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase();

  return (
    <Screen langSelect={langSelect}>
      {invitePreview?.valid && invitePreview.tree_name && (
        <div className="invite-banner" role="status">
          <div className="invite-avatar" aria-hidden="true">{inviterInitials || 'FT'}</div>
          <div>
            <b>{t('inviteBannerTitle', { inviter: inviterName, tree: invitePreview.tree_name })}</b>
            <div className="muted small">
              {t('inviteBannerMeta', {
                n: String(invitePreview.person_count ?? 0),
                role: t(`treeRole_${invitePreview.role ?? 'viewer'}` as MsgKey),
              })}
            </div>
          </div>
        </div>
      )}

      <h2>{t('signInTitle')}</h2>
      <p className="muted">{t('signInText')}</p>

      <button className="btn google-btn" onClick={() => signInOAuth('google')} disabled={busy}>
        <svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true">
          <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
          <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
          <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
          <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
        </svg>
        {t('signInGoogle')}
      </button>

      <button className="btn apple-btn" onClick={() => signInOAuth('apple')} disabled={busy}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
          <path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45z" />
        </svg>
        {t('signInApple')}
      </button>

      <form className="magic-link-form" onSubmit={signInMagicLink}>
        <input
          type="email"
          dir="ltr"
          required
          placeholder={t('signInMagicEmailPlaceholder')}
          value={email}
          disabled={busy}
          onChange={(e) => setEmail(e.target.value)}
        />
        <button type="submit" className="btn tonal" disabled={busy || !email.trim() || (isTurnstileEnabled() && !turnstileToken)}>
          {t('signInMagicBtn')}
        </button>
      </form>

      <TurnstileWidget action={turnstileAction} resetSignal={turnstileReset} onToken={setTurnstileToken} />

      {magicSentTo && <p className="ai-key-ok">{t('signInMagicSent', { email: magicSentTo })}</p>}
      {authError && <p className="error">{authError}</p>}

      <div className="auth-or">{t('or')}</div>
      <button className="btn ghost guest-btn" onClick={onGuest}>{t('guestContinue')}</button>
      <p className="muted small-print">{t('guestHint')}</p>

      <div className="privacy-explainer-grid">
        <div className="privacy-explainer-card">
          <b>{t('privacyCardDeceasedTitle')}</b>
          <p className="muted small">{t('privacyCardDeceasedBody')}</p>
        </div>
        <div className="privacy-explainer-card">
          <b>{t('privacyCardLivingTitle')}</b>
          <p className="muted small">{t('privacyCardLivingBody')}</p>
        </div>
      </div>

      <p className="muted small-print auth-legal">
        {t('authLegalNotice')}{' '}
        <a href={`${import.meta.env.BASE_URL}terms.html`} target="_blank" rel="noreferrer">{t('privacyReadTerms')}</a>
        {' · '}
        <a href={`${import.meta.env.BASE_URL}privacy.html`} target="_blank" rel="noreferrer">{t('privacyReadPolicy')}</a>
      </p>
    </Screen>
  );
}

function Register({ langSelect, profile, onDone, onSignOut }: {
  langSelect: ReactNode; profile: Profile; onDone: () => void; onSignOut: () => void;
}) {
  const { t } = useLang();
  const prev = profile.claim ?? {};
  const [f, setF] = useState<RegisterForm>({
    firstNameHe: prev.firstNameHe ?? '', lastNameHe: prev.lastNameHe ?? '',
    firstName: prev.firstName ?? (profile.display_name?.split(' ')[0] ?? ''),
    lastName: prev.lastName ?? (profile.display_name?.split(' ').slice(1).join(' ') ?? ''),
    father: prev.father ?? '', mother: prev.mother ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const left = 3 - (profile.attempts ?? 0);

  const field = (key: keyof RegisterForm, label: string, dir?: 'rtl' | 'ltr') => (
    <label className="field">
      <span>{label}</span>
      <input dir={dir} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} />
    </label>
  );

  const submit = async () => {
    const hasName = (f.firstNameHe.trim() && f.lastNameHe.trim()) || (f.firstName.trim() && f.lastName.trim());
    if (!hasName || !f.father.trim() || !f.mother.trim()) return setError(t('registerNeedNames'));
    setBusy(true);
    setError('');
    try {
      await cloudStore.register(f);
      onDone();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  return (
    <Screen langSelect={langSelect}>
      <h2>{t('registerTitle')}</h2>
      <p className="muted">{t('registerText')}</p>
      <form className="register-form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="grid2">
          {field('firstNameHe', t('firstNameHe'), 'rtl')}
          {field('lastNameHe', t('lastNameHe'), 'rtl')}
          {field('firstName', t('firstName'), 'ltr')}
          {field('lastName', t('lastName'), 'ltr')}
          {field('father', t('fatherName'))}
          {field('mother', t('motherName'))}
        </div>
        {profile.attempts > 0 && <p className="hint">{t('attemptsLeft', { n: String(Math.max(left, 0)) })}</p>}
        {error && <p className="error">{error}</p>}
        <div className="modal-actions">
          <button type="submit" className="btn primary" disabled={busy || left <= 0}>{t('continue')}</button>
          {profile.registered_at
            ? <button type="button" className="btn ghost" onClick={onDone}>{t('cancel')}</button>
            : <button type="button" className="btn ghost" onClick={onSignOut}>{t('signOut')}</button>}
        </div>
      </form>
    </Screen>
  );
}
