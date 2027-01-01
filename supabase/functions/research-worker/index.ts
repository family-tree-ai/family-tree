// Supabase Edge Function: Cloud AI Research Worker (Issues #26, #27, #37)
// Durable job queue consumer with:
// - Atomic FOR UPDATE SKIP LOCKED claiming (`claim_next_research_run`)
// - Checkpointed resumable execution for 10+ minute multi-ancestor runs
// - Per-step timeouts (`AbortSignal.timeout`) + exponential-backoff retries
// - Heartbeats, overall deadline enforcement, and stuck-job sweeper action
// - Prompt graceful cancellation preserving already-written proposals
// - Idempotent proposal writes (`upsert_research_proposal_idempotent`)
// - Per-run token & estimated USD spend accounting
// - Operator alerting (`worker_alerts` + optional `WORKER_ALERT_WEBHOOK_URL`)

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  buildResearchCompletedEmail,
  readEmailConfig,
  sendTransactionalEmail,
} from '../_shared/email.ts';
import {
  createAiCallLog,
  estimateAiCallCostUsd,
  modelForProvider,
  providerDisplayName,
  sanitizeAiCallError,
  updateAiCallLog,
} from '../_shared/aiCallLog.ts';

interface RunRow {
  id: string;
  tree_id: string;
  created_by: string;
  person_id: string | null;
  provider: 'anthropic' | 'openai' | 'gemini';
  scope: 'person' | 'branch' | 'tree';
  status: string;
  prompt_version_id: string | null;
  attempt_count: number;
  max_retries: number;
  step_timeout_ms: number;
  checkpoint_index: number;
  deadline_at: string | null;
  activity_log: { at: string; message: string }[];
}

interface ProviderResult {
  proposals: RawProposal[];
  inputTokens: number;
  outputTokens: number;
}

interface RawProposal {
  summary: string;
  sourceTitle?: string;
  sourceUrl?: string;
  sourceQuote?: string;
  confidence?: number;
  change?: { people: Record<string, unknown>; unions: Record<string, unknown> };
}

/** Max wall-clock budget per Edge Function slice before checkpointing & yielding cleanly. */
const SLICE_BUDGET_MS = 110_000;
const STEP_RETRY_LIMIT = 2;

Deno.serve(async (req) => {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceKey) {
    return new Response(JSON.stringify({ error: 'Worker env not configured' }), { status: 500 });
  }

  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  const payload = (await req.json().catch(() => ({}))) as {
    action?: 'run' | 'sweep';
    run_id?: string;
    stale_seconds?: number;
  };

  // Mode 1: Stuck-job recovery sweeper (invoked by cron or System Admin)
  if (payload.action === 'sweep') {
    const { data, error } = await admin.rpc('sweep_stuck_research_runs', {
      p_stale_seconds: payload.stale_seconds ?? 120,
    });
    if (error) {
      await notifyWebhook({ code: 'sweeper_error', message: error.message });
      return new Response(JSON.stringify({ error: error.message }), { status: 500 });
    }
    const res = data as { swept_count?: number; failed_count?: number } | null;
    if (res && (res.failed_count ?? 0) > 0) {
      await notifyWebhook({
        code: 'stuck_job_timeout',
        message: `Sweeper marked ${res.failed_count} abandoned research run(s) as failed`,
        metadata: res,
      });
    }
    return new Response(JSON.stringify(res ?? { swept_count: 0 }), { status: 200 });
  }

  // Mode 2: Claim and execute a queued research run
  const workerId = `edge-${crypto.randomUUID().slice(0, 8)}`;
  const { data: claimed, error: claimErr } = await admin.rpc('claim_next_research_run', {
    p_worker_id: workerId,
    p_run_id: payload.run_id ?? null,
    p_overall_timeout_minutes: 15,
  });

  if (claimErr) {
    return new Response(JSON.stringify({ error: claimErr.message }), { status: 500 });
  }
  const run = claimed as RunRow | null;
  if (!run || !run.id) {
    return new Response(JSON.stringify({ status: 'idle', claimed: false }), { status: 200 });
  }

  const sliceStartMs = Date.now();
  const stepTimeoutMs = Math.max(5_000, Math.min(run.step_timeout_ms || 45_000, 120_000));

  try {
    await admin.rpc('heartbeat_research_run', {
      p_run_id: run.id,
      p_progress_pct: Math.max(10, run.checkpoint_index > 0 ? 20 : 10),
      p_log_message: `Worker ${workerId} claimed run (attempt ${run.attempt_count}/${run.max_retries}, checkpoint ${run.checkpoint_index})`,
    });

    // Load deceased-only targets for the tree (IRON PRIVACY GUARDRAIL: never research living individuals)
    const { data: peopleRows, error: peopleErr } = await admin
      .from('people')
      .select('id, data')
      .eq('tree_id', run.tree_id)
      .order('id', { ascending: true });

    if (peopleErr) throw new Error(`Failed loading tree people: ${peopleErr.message}`);

    const deceased = (peopleRows ?? []).filter((r) => Boolean((r.data as { deceased?: boolean })?.deceased));
    const livingExcludedCount = Math.max(0, (peopleRows?.length ?? 0) - deceased.length);
    const scoped = run.scope === 'person' && run.person_id
      ? deceased.filter((r) => r.id === run.person_id)
      : deceased.slice(0, 25);

    if (scoped.length === 0) {
      await admin
        .from('research_runs')
        .update({
          status: 'completed',
          progress_pct: 100,
          total_steps: 0,
          completed_at: new Date().toISOString(),
          heartbeat_at: new Date().toISOString(),
        })
        .eq('id', run.id);
      await notifyResearchCompleted(admin, run.id, 0);
      return new Response(JSON.stringify({ status: 'completed', proposals: 0 }), { status: 200 });
    }

    // Load active prompt template (fallback to built-in default)
    let promptBody =
      'Research deceased ancestor {{person_name}} (born {{birth_date}}, {{birth_place}}). Return JSON array of sourced proposals. Never research living individuals.';
    if (run.prompt_version_id) {
      const { data: tpl } = await admin
        .from('ai_prompt_templates')
        .select('body')
        .eq('id', run.prompt_version_id)
        .maybeSingle();
      if (tpl?.body) promptBody = tpl.body;
    }

    // Decrypt ONLY the runner's own Vault secret server-side
    const { data: keyMeta } = await admin
      .from('user_api_keys')
      .select('vault_secret_id, key_hint')
      .eq('user_id', run.created_by)
      .eq('provider', run.provider)
      .maybeSingle();

    if (!keyMeta?.vault_secret_id) {
      throw Object.assign(new Error(`No Vault API key found for provider ${run.provider}`), { retryable: false });
    }

    const { data: secretRow } = await admin
      .schema('vault')
      .from('decrypted_secrets')
      .select('decrypted_secret')
      .eq('id', keyMeta.vault_secret_id)
      .single();

    const apiKey = secretRow?.decrypted_secret as string | undefined;
    if (!apiKey) {
      throw Object.assign(new Error('Vault secret could not be decrypted'), { retryable: false });
    }

    let createdProposals = 0;
    const startIdx = Math.max(0, run.checkpoint_index || 0);

    for (let i = startIdx; i < scoped.length; i++) {
      // Heartbeat & check cancellation / overall deadline before every provider call
      const { data: hb } = await admin.rpc('heartbeat_research_run', {
        p_run_id: run.id,
        p_checkpoint_index: i,
        p_total_steps: scoped.length,
        p_progress_pct: Math.min(95, 15 + Math.round((i / scoped.length) * 80)),
        p_log_message: `Researching deceased ancestor ${i + 1}/${scoped.length} via ${run.provider}`,
      });

      const hbState = hb as { cancel_requested?: boolean; deadline_exceeded?: boolean } | null;
      if (hbState?.cancel_requested) {
        return new Response(
          JSON.stringify({ status: 'cancelled', proposals: createdProposals, checkpoint: i }),
          { status: 200 },
        );
      }
      if (hbState?.deadline_exceeded) {
        throw Object.assign(new Error('Overall research run deadline exceeded'), { retryable: false });
      }

      // Yield cleanly before Edge Function wall-clock limit so multi-minute runs resume seamlessly
      if (Date.now() - sliceStartMs > SLICE_BUDGET_MS) {
        await admin
          .from('research_runs')
          .update({
            status: 'queued',
            checkpoint_index: i,
            next_retry_at: new Date().toISOString(),
            heartbeat_at: new Date().toISOString(),
          })
          .eq('id', run.id)
          .eq('status', 'running');
        return new Response(
          JSON.stringify({ status: 'requeued_checkpoint', checkpoint: i, total: scoped.length, proposals: createdProposals }),
          { status: 202 },
        );
      }

      const p = scoped[i].data as {
        id: string;
        firstName?: string;
        lastName?: string;
        birth?: { date?: string; place?: string };
        death?: { date?: string; place?: string };
      };
      const fullName = `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim() || p.id;
      const birthYr = p.birth?.date?.slice(0, 4);
      const deathYr = p.death?.date?.slice(0, 4);
      const targetLabel = birthYr || deathYr ? `${fullName} (${birthYr ?? '?'}–${deathYr ?? '?'})` : fullName;
      const fieldsShared = ['name'];
      if (p.birth?.date) fieldsShared.push('birth_date');
      if (p.birth?.place) fieldsShared.push('birth_place');

      const renderedPrompt = promptBody
        .replaceAll('{{person_name}}', fullName)
        .replaceAll('{{birth_date}}', p.birth?.date ?? 'unknown')
        .replaceAll('{{birth_place}}', p.birth?.place ?? 'unknown');

      // Record prompt-free live AI call entry BEFORE calling external provider
      const callLogId = await createAiCallLog(admin, {
        userId: run.created_by,
        treeId: run.tree_id,
        feature: 'research',
        parentJobId: run.id,
        targetPersonId: p.id,
        targetLabel,
        provider: run.provider,
        model: modelForProvider(run.provider),
        keyHint: (keyMeta as { key_hint?: string | null }).key_hint ?? null,
        toolsUsed: run.provider === 'gemini' ? ['google_search'] : ['text_generation'],
        status: 'in_progress',
        stageLabel:
          run.provider === 'gemini'
            ? 'Waiting for Google Gemini response with web search grounding…'
            : `Waiting for ${providerDisplayName(run.provider)} response…`,
        attemptNumber: 1,
        maxAttempts: STEP_RETRY_LIMIT + 1,
        inputSummary: {
          targetType: 'deceased_ancestor',
          personCount: 1,
          livingPeopleExcluded: livingExcludedCount,
          fieldsShared,
          scope: run.scope,
        },
      });

      let result: ProviderResult;
      try {
        result = await callProviderWithStepRetry(
          run.provider,
          apiKey,
          renderedPrompt,
          stepTimeoutMs,
          async ({ attempt, nextAttempt, err }) => {
            const safeErr = sanitizeAiCallError(err);
            await updateAiCallLog(admin, callLogId, {
              status: 'retrying',
              attemptNumber: nextAttempt,
              httpStatus: safeErr.httpStatus,
              stageLabel: `Attempt ${attempt} encountered ${safeErr.httpStatus ? `HTTP ${safeErr.httpStatus}` : 'a temporary error'} — retrying (${nextAttempt}/${STEP_RETRY_LIMIT + 1})…`,
            });
          },
        );
      } catch (stepErr) {
        const safeErr = sanitizeAiCallError(stepErr);
        await updateAiCallLog(admin, callLogId, {
          status: safeErr.status,
          stageLabel: safeErr.status === 'timed_out' ? 'Timed out' : 'Failed',
          httpStatus: safeErr.httpStatus,
          errorCode: safeErr.errorCode,
          errorMessage: safeErr.errorMessage,
          outcomeSummary: safeErr.errorMessage,
          completed: true,
        });
        throw stepErr;
      }

      // Account for tokens & estimated spend immediately per step
      const stepSpendUsd = estimateAiCallCostUsd(run.provider, result.inputTokens, result.outputTokens);
      await admin.rpc('record_research_run_usage', {
        p_run_id: run.id,
        p_input_tokens: result.inputTokens,
        p_output_tokens: result.outputTokens,
        p_spend_usd: stepSpendUsd,
      });

      // Idempotent proposal writes (safe across retries and resumed checkpoints)
      let stepProposals = 0;
      for (let idx = 0; idx < result.proposals.length; idx++) {
        const item = result.proposals[idx];
        const idempotencyKey = buildIdempotencyKey(p.id, item.summary, item.sourceUrl ?? '', idx);
        const { data: upserted } = await admin.rpc('upsert_research_proposal_idempotent', {
          p_run_id: run.id,
          p_tree_id: run.tree_id,
          p_created_by: run.created_by,
          p_person_id: p.id,
          p_idempotency_key: idempotencyKey,
          p_confidence_score: Math.max(0, Math.min(100, Math.round(item.confidence ?? 65))),
          p_proposal: item,
        });
        if ((upserted as { inserted?: boolean } | null)?.inserted) {
          createdProposals++;
          stepProposals++;
        }
      }

      await updateAiCallLog(admin, callLogId, {
        status: 'succeeded',
        stageLabel: 'Completed',
        httpStatus: 200,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        estimatedSpendUsd: stepSpendUsd,
        proposalsCount: stepProposals,
        outcomeSummary:
          stepProposals > 0
            ? `Generated ${stepProposals} private research proposal(s) for ${fullName}. Tree unchanged until approved.`
            : `Completed research for ${fullName} with no new proposals.`,
        completed: true,
      });
    }

    await admin.rpc('heartbeat_research_run', {
      p_run_id: run.id,
      p_checkpoint_index: scoped.length,
      p_total_steps: scoped.length,
      p_progress_pct: 100,
      p_log_message: `Completed with ${createdProposals} private proposal(s).`,
    });

    await admin
      .from('research_runs')
      .update({
        status: 'completed',
        progress_pct: 100,
        completed_at: new Date().toISOString(),
        heartbeat_at: new Date().toISOString(),
      })
      .eq('id', run.id)
      .eq('status', 'running');

    await notifyResearchCompleted(admin, run.id, createdProposals);

    return new Response(JSON.stringify({ status: 'completed', proposals: createdProposals }), { status: 200 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const explicitRetryable = typeof (e as { retryable?: boolean })?.retryable === 'boolean'
      ? (e as { retryable: boolean }).retryable
      : isTransientError(e);

    const { data: updated } = await admin.rpc('fail_or_retry_research_run', {
      p_run_id: run.id,
      p_error_message: msg,
      p_retryable: explicitRetryable,
    });

    const finalStatus = (updated as { status?: string } | null)?.status ?? 'failed';
    if (finalStatus === 'failed') {
      await notifyWebhook({
        code: 'worker_crash',
        run_id: run.id,
        tree_id: run.tree_id,
        provider: run.provider,
        message: msg,
      });
    }

    return new Response(JSON.stringify({ status: finalStatus, error: msg }), {
      status: finalStatus === 'queued' ? 202 : 500,
    });
  }
});

function isTransientError(err: unknown): boolean {
  if (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(408|425|429|500|502|503|504)\b/.test(msg) || /(timeout|timed out|network|fetch failed|rate limit)/i.test(msg);
}

async function callProviderWithStepRetry(
  provider: 'anthropic' | 'openai' | 'gemini',
  apiKey: string,
  prompt: string,
  timeoutMs: number,
  onRetry?: (info: { attempt: number; nextAttempt: number; err: unknown }) => Promise<void>,
): Promise<ProviderResult> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= STEP_RETRY_LIMIT; attempt++) {
    try {
      if (provider === 'anthropic') return await callAnthropic(apiKey, prompt, timeoutMs);
      if (provider === 'openai') return await callOpenAI(apiKey, prompt, timeoutMs);
      return await callGemini(apiKey, prompt, timeoutMs);
    } catch (err) {
      lastErr = err;
      if (attempt >= STEP_RETRY_LIMIT || !isTransientError(err)) throw err;
      if (onRetry) await onRetry({ attempt: attempt + 1, nextAttempt: attempt + 2, err });
      const delayMs = Math.min(8_000, 1_500 * Math.pow(2, attempt));
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastErr;
}

function buildIdempotencyKey(personId: string, summary: string, sourceUrl: string, idx: number): string {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 120);
  const payload = `${norm(personId)}|${norm(summary)}|${norm(sourceUrl)}|${idx}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < payload.length; i++) {
    const ch = payload.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `p_${norm(personId).replace(/[^a-z0-9_-]/g, '_').slice(0, 32)}_${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

function parseProposalsJson(text: string): RawProposal[] {
  const match = text.match(/\[[\s\S]*\]/);
  if (!match) return [];
  try {
    const parsed = JSON.parse(match[0]);
    return Array.isArray(parsed) ? parsed.filter((x) => x && typeof x.summary === 'string') : [];
  } catch {
    return [];
  }
}

async function callAnthropic(apiKey: string, prompt: string, timeoutMs: number): Promise<ProviderResult> {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!res.ok) throw new Error(`Anthropic API returned ${res.status}`);
  const body = (await res.json()) as {
    content?: { text?: string }[];
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  const text = (body.content ?? []).map((c) => c.text ?? '').join('\n');
  return {
    proposals: parseProposalsJson(text),
    inputTokens: body.usage?.input_tokens ?? 0,
    outputTokens: body.usage?.output_tokens ?? 0,
  };
}

async function callOpenAI(apiKey: string, prompt: string, timeoutMs: number): Promise<ProviderResult> {
  const res = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      input: prompt,
    }),
  });
  if (!res.ok) throw new Error(`OpenAI API returned ${res.status}`);
  const body = (await res.json()) as {
    output_text?: string;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  return {
    proposals: parseProposalsJson(body.output_text ?? ''),
    inputTokens: body.usage?.input_tokens ?? 0,
    outputTokens: body.usage?.output_tokens ?? 0,
  };
}

async function callGemini(apiKey: string, prompt: string, timeoutMs: number): Promise<ProviderResult> {
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent';
  const res = await fetch(url, {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'content-type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      tools: [{ google_search: {} }],
    }),
  });
  if (!res.ok) throw new Error(`Gemini API returned ${res.status}`);
  const body = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  };
  const text = (body.candidates ?? [])
    .flatMap((c) => c.content?.parts ?? [])
    .map((p) => p.text ?? '')
    .join('\n');
  return {
    proposals: parseProposalsJson(text),
    inputTokens: body.usageMetadata?.promptTokenCount ?? 0,
    outputTokens: body.usageMetadata?.candidatesTokenCount ?? 0,
  };
}

async function notifyResearchCompleted(
  admin: ReturnType<typeof createClient>,
  runId: string,
  proposalsCount: number,
): Promise<void> {
  try {
    const { data, error } = await admin.rpc('get_research_notification_target', { p_run_id: runId });
    if (error || !data) return;
    const target = data as {
      found?: boolean;
      should_notify?: boolean;
      recipient_user_id?: string;
      recipient_email?: string;
      display_name?: string | null;
      tree_id?: string;
      tree_name?: string;
      provider?: string;
    };
    if (!target.found || !target.should_notify || !target.recipient_email) return;

    const emailConfig = readEmailConfig();
    const content = buildResearchCompletedEmail({
      recipientName: target.display_name,
      treeName: target.tree_name ?? 'My Family Tree',
      provider: target.provider ?? 'AI',
      proposalsCount,
      appUrl: emailConfig.appUrl,
      supportEmail: emailConfig.supportEmail,
    });
    const res = await sendTransactionalEmail(emailConfig, {
      to: target.recipient_email,
      ...content,
    });
    await admin.rpc('record_email_delivery', {
      p_kind: 'research_completed',
      p_recipient_user_id: target.recipient_user_id ?? null,
      p_tree_id: target.tree_id ?? null,
      p_ref_id: runId,
      p_status: res.status,
      p_error: res.status === 'failed' ? res.error : res.status === 'skipped' ? res.reason : null,
    });
  } catch {
    // Best-effort transactional notification; never fail a completed research run
  }
}

async function notifyWebhook(event: Record<string, unknown>): Promise<void> {
  const webhookUrl = Deno.env.get('WORKER_ALERT_WEBHOOK_URL');
  if (!webhookUrl) return;
  try {
    await fetch(webhookUrl, {
      method: 'POST',
      signal: AbortSignal.timeout(5_000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        service: 'family-tree-research-worker',
        at: new Date().toISOString(),
        ...event,
      }),
    });
  } catch {
    // Best-effort webhook alerting; alert is already persisted in public.worker_alerts
  }
}
