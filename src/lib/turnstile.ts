import { supabase } from './supabase';

export type TurnstileAction = 'signup' | 'magic_link' | 'invite_join' | 'gedcom_import';

/** Public Cloudflare Turnstile sitekey configured at build time (empty in local dev). */
export function getTurnstileSiteKey(): string {
  return ((import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined) ?? '').trim();
}

export function isTurnstileEnabled(): boolean {
  return getTurnstileSiteKey().length > 0;
}

/**
 * Verify a single-use Turnstile token via the server-side `turnstile-verify` Edge Function.
 * When Turnstile is not configured (e.g. local dev without sitekey), returns cleanly.
 */
export async function verifyTurnstileToken(token: string, action: TurnstileAction): Promise<void> {
  if (!isTurnstileEnabled()) return;
  if (!token || token.length > 2048) {
    throw new Error('TURNSTILE_FAILED');
  }
  if (!supabase) return;
  const { data, error } = await supabase.functions.invoke('turnstile-verify', {
    body: { token, action },
  });
  if (error || !(data as { success?: boolean } | null)?.success) {
    throw new Error('TURNSTILE_FAILED');
  }
}
