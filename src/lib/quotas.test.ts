import { describe, expect, it } from 'vitest';
import {
  DEFAULT_QUOTAS,
  formatAbuseError,
  inferMimeType,
  parseAbuseErrorCode,
  validateGedcomPeopleCount,
  validateUploadFile,
} from './quotas';

describe('quotas & abuse prevention', () => {
  it('validates upload file size and allowed MIME types', () => {
    expect(validateUploadFile({ name: 'portrait.jpg', type: 'image/jpeg', size: 1024 })).toEqual({
      ok: true,
      mimeType: 'image/jpeg',
    });
    expect(validateUploadFile({ name: 'record.pdf', type: '', size: 4096 })).toEqual({
      ok: true,
      mimeType: 'application/pdf',
    });
    expect(validateUploadFile({ name: 'letter.txt', type: '', size: 1024 })).toEqual({
      ok: true,
      mimeType: 'text/plain',
    });
    expect(validateUploadFile({ name: 'huge.jpg', type: 'image/jpeg', size: DEFAULT_QUOTAS.max_upload_file_bytes + 1 })).toEqual({
      ok: false,
      code: 'QUOTA_FILE_TOO_LARGE',
    });
    expect(validateUploadFile({ name: 'script.html', type: 'text/html', size: 512 })).toEqual({
      ok: false,
      code: 'QUOTA_MIME_NOT_ALLOWED',
    });
    expect(validateUploadFile({ name: 'payload.exe', type: 'application/octet-stream', size: 512 })).toEqual({
      ok: false,
      code: 'QUOTA_MIME_NOT_ALLOWED',
    });
  });

  it('infers MIME type from common extensions when browser omits type', () => {
    expect(inferMimeType('photo.PNG', '')).toBe('image/png');
    expect(inferMimeType('scan.webp', '')).toBe('image/webp');
    expect(inferMimeType('unknown.bin', '')).toBe('');
  });

  it('validates GEDCOM people count against platform quota', () => {
    expect(validateGedcomPeopleCount(500)).toEqual({ ok: true });
    expect(validateGedcomPeopleCount(DEFAULT_QUOTAS.max_gedcom_people)).toEqual({ ok: true });
    expect(validateGedcomPeopleCount(DEFAULT_QUOTAS.max_gedcom_people + 1)).toEqual({
      ok: false,
      code: 'QUOTA_GEDCOM_TOO_LARGE',
    });
  });

  it('parses structured server error codes and formats localized messages', () => {
    expect(parseAbuseErrorCode(new Error('RATE_LIMIT_EXCEEDED: Too many create_invite requests'))).toBe(
      'RATE_LIMIT_EXCEEDED',
    );
    expect(parseAbuseErrorCode(new Error('QUOTA_CONCURRENT_RESEARCH: Maximum concurrent AI research runs (2) reached'))).toBe(
      'QUOTA_CONCURRENT_RESEARCH',
    );
    expect(parseAbuseErrorCode(new Error('TURNSTILE_FAILED'))).toBe('TURNSTILE_FAILED');
    expect(parseAbuseErrorCode(new Error('Some unrelated database error'))).toBeNull();

    const fakeT = (k: never) => `[i18n:${String(k)}]`;
    expect(formatAbuseError(new Error('QUOTA_STORAGE_LIMIT: exceeded'), fakeT)).toBe(
      '[i18n:errStorageQuotaExceeded]',
    );
    expect(formatAbuseError(new Error('plain error'), fakeT)).toBe('plain error');
  });
});
