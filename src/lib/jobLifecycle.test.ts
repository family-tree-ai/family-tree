import { describe, expect, it } from 'vitest';
import {
  buildProposalIdempotencyKey,
  computeBackoffMs,
  estimateProviderCostUsd,
  isJobStuck,
  isOverallDeadlineExceeded,
  isRetryableError,
  isRetryableHttpStatus,
  isValidJobTransition,
  TERMINAL_JOB_STATUSES,
} from './jobLifecycle';

describe('jobLifecycle', () => {
  it('enforces valid job lifecycle transitions', () => {
    expect(isValidJobTransition('queued', 'running')).toBe(true);
    expect(isValidJobTransition('running', 'completed')).toBe(true);
    expect(isValidJobTransition('running', 'failed')).toBe(true);
    expect(isValidJobTransition('running', 'cancelled')).toBe(true);
    expect(isValidJobTransition('running', 'queued')).toBe(true); // retry / chunked resume
    expect(isValidJobTransition('completed', 'running')).toBe(false);
    expect(isValidJobTransition('completed', 'queued')).toBe(false);
    expect(isValidJobTransition('failed', 'queued')).toBe(true); // admin requeue
    expect(TERMINAL_JOB_STATUSES.has('completed')).toBe(true);
    expect(TERMINAL_JOB_STATUSES.has('running')).toBe(false);
  });

  it('computes capped exponential backoff with optional jitter', () => {
    expect(computeBackoffMs(1)).toBe(15_000);
    expect(computeBackoffMs(2)).toBe(45_000);
    expect(computeBackoffMs(3)).toBe(135_000);
    expect(computeBackoffMs(10)).toBe(900_000); // capped
    expect(computeBackoffMs(1, { jitter: 0.2 })).toBe(18_000);
  });

  it('classifies retryable HTTP statuses and transient errors accurately', () => {
    expect(isRetryableHttpStatus(429)).toBe(true);
    expect(isRetryableHttpStatus(503)).toBe(true);
    expect(isRetryableHttpStatus(408)).toBe(true);
    expect(isRetryableHttpStatus(400)).toBe(false);
    expect(isRetryableHttpStatus(401)).toBe(false);
    expect(isRetryableHttpStatus(403)).toBe(false);

    expect(isRetryableError(new Error('Anthropic API returned 429'))).toBe(true);
    expect(isRetryableError(new Error('OpenAI API returned 502'))).toBe(true);
    expect(isRetryableError(new Error('Request timed out'))).toBe(true);
    expect(isRetryableError(new Error('No Vault API key found for provider openai'))).toBe(false);
  });

  it('detects stuck jobs and overall deadline expiration', () => {
    const now = Date.parse('2026-12-22T12:10:00Z');
    expect(
      isJobStuck({ status: 'running', heartbeat_at: '2026-12-22T12:07:00Z' }, now, 120_000),
    ).toBe(true);
    expect(
      isJobStuck({ status: 'running', heartbeat_at: '2026-12-22T12:09:30Z' }, now, 120_000),
    ).toBe(false);
    expect(
      isJobStuck({ status: 'queued', heartbeat_at: '2026-12-22T11:00:00Z' }, now, 120_000),
    ).toBe(false);

    expect(isOverallDeadlineExceeded('2026-12-22T12:09:59Z', now)).toBe(true);
    expect(isOverallDeadlineExceeded('2026-12-22T12:15:00Z', now)).toBe(false);
    expect(isOverallDeadlineExceeded(null, now)).toBe(false);
  });

  it('estimates provider token costs in USD', () => {
    expect(estimateProviderCostUsd('anthropic', 100_000, 10_000)).toBe(0.45);
    expect(estimateProviderCostUsd('openai', 1_000_000, 1_000_000)).toBe(0.75);
    expect(estimateProviderCostUsd('gemini', 500_000, 250_000)).toBe(0.225);
    expect(estimateProviderCostUsd('anthropic', -10, 0)).toBe(0);
  });

  it('produces deterministic idempotency keys for identical proposals', () => {
    const k1 = buildProposalIdempotencyKey({
      personId: 'p1',
      summary: 'Found birth record in 1892',
      sourceUrl: 'https://archive.example/1892',
    });
    const k2 = buildProposalIdempotencyKey({
      personId: 'p1',
      summary: '  found   birth record in 1892 ',
      sourceUrl: 'https://archive.example/1892',
    });
    const k3 = buildProposalIdempotencyKey({
      personId: 'p1',
      summary: 'Found marriage record in 1915',
      sourceUrl: 'https://archive.example/1915',
    });
    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
  });
});
