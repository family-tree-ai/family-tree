import { useCallback, useEffect, useState } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

/**
 * Pure helper mirroring `public/sw.js` cache-eligibility guardrails so unit tests
 * can guarantee private Supabase / API / auth / storage traffic is never cached.
 */
export function isSafePwaCacheUrl(urlString: string, origin: string, method = 'GET'): boolean {
  if (method.toUpperCase() !== 'GET') return false;
  let url: URL;
  try {
    url = new URL(urlString, origin);
  } catch {
    return false;
  }
  if (url.origin !== origin) return false;
  if (/\.supabase\.co$/i.test(url.hostname)) return false;
  if (/\/(rest|auth|storage|functions|realtime)\/v\d+\//i.test(url.pathname)) return false;
  return (
    /\.(js|css|png|jpg|jpeg|webp|svg|ico|woff2?|webmanifest|html)$/i.test(url.pathname) ||
    url.pathname.endsWith('/')
  );
}

/** Detect whether the app is currently running as an installed standalone PWA. */
export function isRunningStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return Boolean(
    window.matchMedia?.('(display-mode: standalone)').matches || nav.standalone === true,
  );
}

/** Detect iOS Safari where users install via Share → Add to Home Screen. */
export function isIosSafari(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  const isIos = /iPad|iPhone|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS/i.test(ua);
  return isIos && isSafari;
}

/**
 * Register the relative-scoped service worker (`./sw.js`) so the PWA works identically
 * on production (`/`) and develop (`/dev/`). Safe no-op in dev mode or unsupported browsers.
 */
export function registerServiceWorker(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  if (!import.meta.env.PROD) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {
      // Service worker registration is progressive enhancement; never block the app.
    });
  });
}

let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
const listeners = new Set<() => void>();

function initInstallListener() {
  if (typeof window === 'undefined') return;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e as BeforeInstallPromptEvent;
    listeners.forEach((fn) => fn());
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    listeners.forEach((fn) => fn());
  });
}

initInstallListener();

/** React hook exposing Android/Chrome install prompt state + iOS Safari fallback detection. */
export function usePwaInstall() {
  const [, setTick] = useState(0);
  const [installed, setInstalled] = useState<boolean>(() => isRunningStandalone());

  useEffect(() => {
    const bump = () => {
      setInstalled(isRunningStandalone());
      setTick((n) => n + 1);
    };
    listeners.add(bump);
    const mq = window.matchMedia?.('(display-mode: standalone)');
    mq?.addEventListener?.('change', bump);
    return () => {
      listeners.delete(bump);
      mq?.removeEventListener?.('change', bump);
    };
  }, []);

  const promptInstall = useCallback(async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
    if (!deferredInstallPrompt) return 'unavailable';
    const evt = deferredInstallPrompt;
    deferredInstallPrompt = null;
    listeners.forEach((fn) => fn());
    await evt.prompt();
    const { outcome } = await evt.userChoice;
    if (outcome === 'accepted') setInstalled(true);
    return outcome;
  }, []);

  return {
    canInstall: !installed && deferredInstallPrompt !== null,
    isInstalled: installed,
    isIos: !installed && isIosSafari(),
    promptInstall,
  };
}
