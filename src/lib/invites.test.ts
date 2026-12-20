import { describe, it, expect } from 'vitest';
import {
  buildInviteUrl,
  buildWhatsAppShareUrl,
  generateInviteCode,
  parseJoinCodeFromHash,
  renderInviteQrDataUrl,
} from './invites';

describe('invite helpers', () => {
  it('generates URL-safe invite codes of the requested length', () => {
    const code = generateInviteCode(12);
    expect(code).toHaveLength(12);
    expect(code).toMatch(/^[A-Za-z0-9]+$/);
    expect(code).not.toBe(generateInviteCode(12));
  });

  it('builds and parses #join/<code> and #join=<code> invite links', () => {
    const url = buildInviteUrl('AbCd1234', 'https://example.test', '/family-tree/');
    expect(url).toBe('https://example.test/family-tree/#join/AbCd1234');

    expect(parseJoinCodeFromHash('#join/AbCd1234')).toBe('AbCd1234');
    expect(parseJoinCodeFromHash('#join=XyZ987')).toBe('XyZ987');
    expect(parseJoinCodeFromHash('#p=I1&view=map')).toBeNull();
    expect(parseJoinCodeFromHash('')).toBeNull();
  });

  it('builds WhatsApp share URLs and renders PNG QR code data URLs', async () => {
    const inviteUrl = 'https://example.test/#join/AbCd1234';
    const wa = buildWhatsAppShareUrl(inviteUrl, 'Join our tree:');
    expect(wa).toBe(`https://wa.me/?text=${encodeURIComponent(`Join our tree:\n${inviteUrl}`)}`);

    const qr = await renderInviteQrDataUrl(inviteUrl);
    expect(qr.startsWith('data:image/png;base64,')).toBe(true);
  });
});
