// Shared Prompt-Free AI Call Logging Helper (Issue #103)
//
// Used by Supabase Edge Functions (`research-worker`, `analyze-upload`) to
// record every BYOK AI provider call made on a user's behalf in `public.ai_call_logs`.
//
// IRON GUARDRAIL — ZERO PROMPT EXPOSURE:
//   Never pass system prompts, prompt template bodies, rendered prompts,
//   raw request bodies, or plaintext API keys to this helper.

export type AiLogProvider = 'anthropic' | 'openai' | 'gemini';
export type AiLogFeature = 'research' | 'file_upload';
export type AiLogStatus =
  | 'queued'
  | 'in_progress'
  | 'retrying'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'timed_out';

export interface SupabaseAdminLike {
  rpc: (fn: string, params?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
}

export function modelForProvider(provider: AiLogProvider): string {
  if (provider === 'anthropic') return 'claude-sonnet-4-20250514';
  if (provider === 'openai') return 'gpt-4o-mini';
  return 'gemini-2.5-flash';
}

export function providerDisplayName(provider: AiLogProvider): string {
  if (provider === 'anthropic') return 'Anthropic (Claude)';
  if (provider === 'openai') return 'OpenAI (GPT)';
  return 'Google Gemini';
}

export function estimateAiCallCostUsd(
  provider: AiLogProvider,
  inputTokens: number,
  outputTokens: number,
): number {
  const rates =
    provider === 'anthropic'
      ? { input: 3.0, output: 15.0 }
      : { input: 0.15, output: 0.6 };
  const raw =
    (Math.max(0, inputTokens) / 1_000_000) * rates.input +
    (Math.max(0, outputTokens) / 1_000_000) * rates.output;
  return Math.round(raw * 1_000_000) / 1_000_000;
}

/**
 * Sanitize an error into a safe, user-friendly status + message.
 * Strips any accidental API keys, bearer tokens, or multi-line stack traces.
 */
export function sanitizeAiCallError(err: unknown): {
  status: 'failed' | 'timed_out';
  httpStatus: number | null;
  errorCode: string;
  errorMessage: string;
} {
  const isTimeout =
    (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) ||
    (err instanceof Error && /timeout|timed out|aborted/i.test(err.message));

  const rawMsg = err instanceof Error ? err.message : String(err ?? 'Unknown provider error');
  const firstLine = rawMsg.split(/\r?\n/)[0] ?? rawMsg;
  const httpMatch = firstLine.match(/\b(400|401|402|403|404|408|413|422|429|500|502|503|504)\b/);
  const httpStatus = httpMatch ? Number(httpMatch[1]) : null;

  // Scrub any secret-like tokens before storing
  const scrubbed = firstLine
    .replace(/\b(sk-ant-|sk-proj-|sk-|AQ\.|AIza)[A-Za-z0-9._-]{6,}\b/g, '[redacted-key]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .slice(0, 320);

  if (isTimeout) {
    return {
      status: 'timed_out',
      httpStatus: httpStatus ?? 504,
      errorCode: 'timeout',
      errorMessage: 'The AI provider did not respond before the step timeout.',
    };
  }
  if (httpStatus === 401 || httpStatus === 403) {
    return {
      status: 'failed',
      httpStatus,
      errorCode: `http_${httpStatus}`,
      errorMessage: `Provider rejected your API key (HTTP ${httpStatus}). Check or replace your key in Settings -> AI Keys.`,
    };
  }
  if (httpStatus === 429) {
    return {
      status: 'failed',
      httpStatus,
      errorCode: 'rate_limited',
      errorMessage: 'Provider rate limit or quota exceeded (HTTP 429). Wait briefly or check your provider billing.',
    };
  }
  if (httpStatus && httpStatus >= 500) {
    return {
      status: 'failed',
      httpStatus,
      errorCode: `http_${httpStatus}`,
      errorMessage: `Provider service was temporarily unavailable (HTTP ${httpStatus}).`,
    };
  }
  return {
    status: 'failed',
    httpStatus,
    errorCode: httpStatus ? `http_${httpStatus}` : 'provider_error',
    errorMessage: scrubbed || 'AI provider call failed.',
  };
}

export async function createAiCallLog(
  admin: SupabaseAdminLike,
  input: {
    userId: string;
    treeId: string;
    feature: AiLogFeature;
    parentJobId?: string | null;
    targetPersonId?: string | null;
    targetLabel: string;
    provider: AiLogProvider;
    model?: string;
    keyHint?: string | null;
    toolsUsed?: string[];
    status?: AiLogStatus;
    stageLabel: string;
    attemptNumber?: number;
    maxAttempts?: number;
    inputSummary: Record<string, unknown>;
  },
): Promise<string | null> {
  try {
    const { data, error } = await admin.rpc('service_create_ai_call_log', {
      p_user_id: input.userId,
      p_tree_id: input.treeId,
      p_feature: input.feature,
      p_parent_job_id: input.parentJobId ?? null,
      p_target_person_id: input.targetPersonId ?? null,
      p_target_label: input.targetLabel,
      p_provider: input.provider,
      p_model: input.model ?? modelForProvider(input.provider),
      p_key_hint: input.keyHint ?? null,
      p_tools_used: input.toolsUsed ?? [],
      p_status: input.status ?? 'in_progress',
      p_stage_label: input.stageLabel,
      p_attempt_number: input.attemptNumber ?? 1,
      p_max_attempts: input.maxAttempts ?? 1,
      p_input_summary: input.inputSummary,
    });
    if (error || typeof data !== 'string') return null;
    return data;
  } catch {
    return null;
  }
}

export async function updateAiCallLog(
  admin: SupabaseAdminLike,
  callId: string | null,
  patch: {
    status?: AiLogStatus;
    stageLabel?: string;
    attemptNumber?: number;
    httpStatus?: number | null;
    inputTokens?: number;
    outputTokens?: number;
    estimatedSpendUsd?: number;
    proposalsCount?: number;
    outcomeSummary?: string;
    errorCode?: string | null;
    errorMessage?: string | null;
    completed?: boolean;
  },
): Promise<void> {
  if (!callId) return;
  try {
    await admin.rpc('service_update_ai_call_log', {
      p_call_id: callId,
      p_status: patch.status ?? null,
      p_stage_label: patch.stageLabel ?? null,
      p_attempt_number: patch.attemptNumber ?? null,
      p_http_status: patch.httpStatus ?? null,
      p_input_tokens: patch.inputTokens ?? null,
      p_output_tokens: patch.outputTokens ?? null,
      p_estimated_spend_usd: patch.estimatedSpendUsd ?? null,
      p_proposals_count: patch.proposalsCount ?? null,
      p_outcome_summary: patch.outcomeSummary ?? null,
      p_error_code: patch.errorCode ?? null,
      p_error_message: patch.errorMessage ?? null,
      p_completed: patch.completed ?? false,
    });
  } catch {
    // Best-effort telemetry; never interrupt the core AI workflow
  }
}
