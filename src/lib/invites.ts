import QRCode from 'qrcode';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

/** Generate a random URL-safe invite code (omitting visually ambiguous 0/O/1/l/I). */
export function generateInviteCode(length = 12): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return out;
}

/** Build a shareable `#join/<code>` invite URL for the current deployment. */
export function buildInviteUrl(
  code: string,
  origin: string = typeof location !== 'undefined' ? location.origin : '',
  pathname: string = typeof location !== 'undefined' ? location.pathname : '/',
): string {
  const cleanCode = code.trim();
  return `${origin}${pathname}#join/${encodeURIComponent(cleanCode)}`;
}

/** Parse an invite code from `#join/<code>` or `#join=<code>`. */
export function parseJoinCodeFromHash(hash: string): string | null {
  const trimmed = hash.replace(/^#/, '').trim();
  const slash = trimmed.match(/^join\/([^&#?]+)/i);
  if (slash?.[1]) return decodeURIComponent(slash[1]);
  const params = new URLSearchParams(trimmed);
  const param = params.get('join');
  return param ? param.trim() : null;
}

/** Build a WhatsApp share URL containing a message and invite link. */
export function buildWhatsAppShareUrl(inviteUrl: string, message: string): string {
  const text = message ? `${message}\n${inviteUrl}` : inviteUrl;
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

/** Render a scannable QR code PNG data URL for an invite link. */
export async function renderInviteQrDataUrl(inviteUrl: string): Promise<string> {
  return QRCode.toDataURL(inviteUrl, {
    width: 240,
    margin: 2,
    color: { dark: '#231f1b', light: '#fffcf7' },
  });
}
