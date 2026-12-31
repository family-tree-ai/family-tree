/** Dedicated support email address (overridable via VITE_SUPPORT_EMAIL per environment). */
const configuredSupport = (import.meta.env.VITE_SUPPORT_EMAIL as string | undefined)?.trim();

export const SUPPORT_EMAIL = configuredSupport && configuredSupport.includes('@')
  ? configuredSupport
  : 'support@myfamilytree.app';

export function supportMailto(subject?: string): string {
  return subject
    ? `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}`
    : `mailto:${SUPPORT_EMAIL}`;
}
