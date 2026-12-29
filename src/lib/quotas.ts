export interface PlatformQuotas {
  max_upload_file_bytes: number;
  allowed_mime_types: string[];
  default_tree_storage_quota_mb: number;
  max_tree_storage_objects: number;
  max_gedcom_people: number;
  max_concurrent_research_runs: number;
  rate_limit_invites_per_hour: number;
  rate_limit_gedcom_imports_per_hour: number;
  rate_limit_uploads_per_hour: number;
  rate_limit_research_runs_per_hour: number;
}

export const DEFAULT_QUOTAS: PlatformQuotas = {
  max_upload_file_bytes: 20 * 1024 * 1024, // 20 MB
  allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf', 'text/plain'],
  default_tree_storage_quota_mb: 250,
  max_tree_storage_objects: 500,
  max_gedcom_people: 2500,
  max_concurrent_research_runs: 2,
  rate_limit_invites_per_hour: 20,
  rate_limit_gedcom_imports_per_hour: 5,
  rate_limit_uploads_per_hour: 60,
  rate_limit_research_runs_per_hour: 10,
};

export type AbuseErrorCode =
  | 'RATE_LIMIT_EXCEEDED'
  | 'QUOTA_FILE_TOO_LARGE'
  | 'QUOTA_MIME_NOT_ALLOWED'
  | 'QUOTA_STORAGE_LIMIT'
  | 'QUOTA_OBJECT_COUNT_LIMIT'
  | 'QUOTA_GEDCOM_TOO_LARGE'
  | 'QUOTA_CONCURRENT_RESEARCH'
  | 'TURNSTILE_FAILED';

const KNOWN_CODES: readonly AbuseErrorCode[] = [
  'RATE_LIMIT_EXCEEDED',
  'QUOTA_FILE_TOO_LARGE',
  'QUOTA_MIME_NOT_ALLOWED',
  'QUOTA_STORAGE_LIMIT',
  'QUOTA_OBJECT_COUNT_LIMIT',
  'QUOTA_GEDCOM_TOO_LARGE',
  'QUOTA_CONCURRENT_RESEARCH',
  'TURNSTILE_FAILED',
];

/** Infer MIME type from file extension when the browser leaves `file.type` empty. */
export function inferMimeType(fileName: string, declaredType: string): string {
  const clean = declaredType.trim().toLowerCase();
  if (clean) return clean;
  const ext = fileName.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'txt') return 'text/plain';
  return '';
}

/** Validate a single file against size and allowed MIME type quotas before uploading. */
export function validateUploadFile(
  file: { size: number; type: string; name: string },
  quotas: Pick<PlatformQuotas, 'max_upload_file_bytes' | 'allowed_mime_types'> = DEFAULT_QUOTAS,
): { ok: true; mimeType: string } | { ok: false; code: 'QUOTA_FILE_TOO_LARGE' | 'QUOTA_MIME_NOT_ALLOWED' } {
  if (file.size <= 0 || file.size > quotas.max_upload_file_bytes) {
    return { ok: false, code: 'QUOTA_FILE_TOO_LARGE' };
  }
  const mimeType = inferMimeType(file.name, file.type);
  if (!mimeType || !quotas.allowed_mime_types.includes(mimeType)) {
    return { ok: false, code: 'QUOTA_MIME_NOT_ALLOWED' };
  }
  return { ok: true, mimeType };
}

/** Validate GEDCOM import people count against platform quota. */
export function validateGedcomPeopleCount(
  peopleCount: number,
  quotas: Pick<PlatformQuotas, 'max_gedcom_people'> = DEFAULT_QUOTAS,
): { ok: true } | { ok: false; code: 'QUOTA_GEDCOM_TOO_LARGE' } {
  if (peopleCount > quotas.max_gedcom_people) {
    return { ok: false, code: 'QUOTA_GEDCOM_TOO_LARGE' };
  }
  return { ok: true };
}

/** Extract a structured abuse/quota error code from an RPC or Edge Function error. */
export function parseAbuseErrorCode(err: unknown): AbuseErrorCode | null {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  for (const code of KNOWN_CODES) {
    if (msg.includes(code)) return code;
  }
  return null;
}

const CODE_TO_I18N_KEY: Record<AbuseErrorCode, string> = {
  RATE_LIMIT_EXCEEDED: 'errRateLimitExceeded',
  QUOTA_FILE_TOO_LARGE: 'fileTooBig',
  QUOTA_MIME_NOT_ALLOWED: 'errMimeNotAllowed',
  QUOTA_STORAGE_LIMIT: 'errStorageQuotaExceeded',
  QUOTA_OBJECT_COUNT_LIMIT: 'errObjectCountQuotaExceeded',
  QUOTA_GEDCOM_TOO_LARGE: 'errGedcomTooLarge',
  QUOTA_CONCURRENT_RESEARCH: 'errConcurrentResearchQuota',
  TURNSTILE_FAILED: 'errTurnstileFailed',
};

/** Map a server quota/rate-limit/Turnstile error to a localized user-facing message. */
export function formatAbuseError(
  err: unknown,
  t: (key: never, vars?: Record<string, string>) => string,
): string {
  const code = parseAbuseErrorCode(err);
  if (code) {
    const key = CODE_TO_I18N_KEY[code];
    return t(key as never);
  }
  return err instanceof Error ? err.message : String(err);
}
