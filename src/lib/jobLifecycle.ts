import type { AiProvider } from './aiKeys';

export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export const TERMINAL_JOB_STATUSES: ReadonlySet<JobStatus> = new Set(['completed', 'failed', 'cancelled']);

export const DEFAULT_STEP_TIMEOUT_MS = 45_000;
export const DEFAULT_OVERALL_TIMEOUT_MS = 15 * 60_000;
export const DEFAULT_STALE_HEARTBEAT_MS = 120_000;
export const DEFAULT_MAX_RETRIES = 3;

const ALLOWED_TRANSITIONS: Record<JobStatus, readonly JobStatus[]> = {
  queued: ['running', 'cancelled', 'failed'],
  running: ['completed', 'failed', 'cancelled', 'queued'],
  completed: [],
  failed: ['queued'], // system admin manual requeue
  cancelled: ['queued'], // system admin manual requeue
};

/** Verify whether transitioning a research job from `from` to `to` is valid. */
export function isValidJobTransition(from: JobStatus, to: JobStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/**
 * Compute capped exponential backoff delay in milliseconds.
 * `attempt` is 1-indexed (attempt 1 -> baseMs, attempt 2 -> baseMs * 3, etc.).
 * Optional `jitterRatio` (0..0.5) adds deterministic or random jitter.
 */
export function computeBackoffMs(
  attempt: number,
  options: { baseMs?: number; factor?: number; maxMs?: number; jitter?: number } = {},
): number {
  const baseMs = Math.max(100, options.baseMs ?? 15_000);
  const factor = Math.max(1.5, options.factor ?? 3);
  const maxMs = Math.max(baseMs, options.maxMs ?? 900_000);
  const exp = Math.max(0, Math.floor(attempt) - 1);
  const raw = Math.min(maxMs, Math.round(baseMs * Math.pow(factor, exp)));
  const jitter = Math.max(0, Math.min(0.5, options.jitter ?? 0));
  return Math.min(maxMs, Math.round(raw * (1 + jitter)));
}

/** Classify whether an HTTP status from an AI provider is transient and safe to retry. */
export function isRetryableHttpStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
}

/** Classify whether a thrown worker error is transient (timeout, network, rate limit, 5xx). */
export function isRetryableError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/\b(408|425|429|500|502|503|504)\b/.test(msg)) return true;
  if (/(timeout|timed out|network|fetch failed|econnreset|temporarily unavailable|rate limit)/i.test(msg)) {
    return true;
  }
  return false;
}

/** Return true if a running job's heartbeat has gone stale beyond `staleThresholdMs`. */
export function isJobStuck(
  job: { status: JobStatus; heartbeat_at?: string | null; started_at?: string | null; created_at?: string | null },
  nowMs: number = Date.now(),
  staleThresholdMs: number = DEFAULT_STALE_HEARTBEAT_MS,
): boolean {
  if (job.status !== 'running') return false;
  const refIso = job.heartbeat_at ?? job.started_at ?? job.created_at;
  if (!refIso) return false;
  const refMs = Date.parse(refIso);
  if (Number.isNaN(refMs)) return false;
  return nowMs - refMs > staleThresholdMs;
}

/** Return true if a job's overall wall-clock deadline has passed. */
export function isOverallDeadlineExceeded(
  deadlineIso: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!deadlineIso) return false;
  const ms = Date.parse(deadlineIso);
  return !Number.isNaN(ms) && ms <= nowMs;
}

/** Per-1M-token reference pricing (USD) used for best-effort spend accounting. */
const PROVIDER_RATES_PER_MILLION: Record<AiProvider, { input: number; output: number }> = {
  anthropic: { input: 3.0, output: 15.0 }, // Claude Sonnet
  openai: { input: 0.15, output: 0.6 }, // GPT-4o-mini
  gemini: { input: 0.15, output: 0.6 }, // Gemini 2.5 Flash
};

/** Estimate USD spend (rounded to 4 decimal places) from token usage. */
export function estimateProviderCostUsd(
  provider: AiProvider,
  inputTokens: number,
  outputTokens: number,
): number {
  const rates = PROVIDER_RATES_PER_MILLION[provider] ?? { input: 1.0, output: 3.0 };
  const inTok = Math.max(0, inputTokens);
  const outTok = Math.max(0, outputTokens);
  const raw = (inTok / 1_000_000) * rates.input + (outTok / 1_000_000) * rates.output;
  return Math.round(raw * 10_000) / 10_000;
}

/**
 * Build a deterministic per-run idempotency key for a research proposal so
 * retries or resumed chunks never insert duplicate proposals.
 */
export function buildProposalIdempotencyKey(input: {
  personId: string;
  summary: string;
  sourceUrl?: string;
  index?: number;
}): string {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 120);
  const payload = `${norm(input.personId)}|${norm(input.summary)}|${norm(input.sourceUrl ?? '')}|${input.index ?? 0}`;
  // Deterministic FNV-1a 64-bit-like dual 32-bit hash (no async crypto needed)
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < payload.length; i++) {
    const ch = payload.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const hex1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const hex2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `p_${norm(input.personId).replace(/[^a-z0-9_-]/g, '_').slice(0, 32)}_${hex1}${hex2}`;
}
