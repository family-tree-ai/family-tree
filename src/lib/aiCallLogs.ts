import type { AiProvider } from './aiKeys';

export type AiCallFeature = 'research' | 'file_upload';

export type AiCallStatus =
  | 'queued'
  | 'in_progress'
  | 'retrying'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'timed_out';

export interface AiCallInputSummary {
  targetType?: 'deceased_ancestor' | 'uploaded_file' | string;
  personCount?: number;
  livingPeopleExcluded?: number;
  fieldsShared?: string[];
  scope?: string;
  fileName?: string;
  mimeType?: string;
  fileSizeBytes?: number;
  treeContextPeopleCount?: number;
  livingPeopleCount?: number;
  livingPeopleDetailsRedacted?: boolean;
  userContextNoteIncluded?: boolean;
}

export interface AiCallLogEntry {
  id: string;
  tree_id: string | null;
  tree_name?: string;
  feature: AiCallFeature;
  parent_job_id: string | null;
  target_person_id: string | null;
  target_label: string;
  provider: AiProvider;
  model: string;
  key_hint: string | null;
  tools_used: string[];
  status: AiCallStatus;
  stage_label: string;
  attempt_number: number;
  max_attempts: number;
  http_status: number | null;
  input_tokens: number;
  output_tokens: number;
  estimated_spend_usd: number;
  proposals_count: number;
  input_summary: AiCallInputSummary;
  outcome_summary: string | null;
  error_code: string | null;
  error_message: string | null;
  started_at: string;
  completed_at: string | null;
  duration_ms: number | null;
  created_at: string;
  updated_at: string;
}

export interface AiCallLogSummary {
  active_count: number;
  running_count: number;
  retrying_count: number;
  total_30d: number;
  succeeded_30d: number;
  failed_30d: number;
  input_tokens_30d: number;
  output_tokens_30d: number;
  estimated_spend_usd_30d: number;
}

export interface AiCallLogListResponse {
  calls: AiCallLogEntry[];
  summary: AiCallLogSummary;
}

export interface AiActiveCallsPayload {
  count: number;
  calls: AiCallLogEntry[];
}

export interface CallTimelineStep {
  label: string;
  detail: string;
  state: 'done' | 'active' | 'warn' | 'fail' | 'pending';
}

const DISALLOWED_PROMPT_KEYS = new Set([
  'prompt',
  'prompts',
  'system_prompt',
  'systemPrompt',
  'system_instruction',
  'systemInstruction',
  'rendered_prompt',
  'renderedPrompt',
  'template',
  'template_body',
  'messages',
  'contents',
  'raw_request',
  'rawRequest',
  'request_body',
  'requestBody',
  'api_key',
  'apiKey',
]);

export function isActiveAiCallStatus(status: AiCallStatus | string): boolean {
  return status === 'queued' || status === 'in_progress' || status === 'retrying';
}

/**
 * Defense-in-depth client sanitizer ensuring no prompt/secret keys ever reach the UI
 * even if an older or third-party record included unexpected fields.
 */
export function stripDisallowedPromptFields(raw: unknown): AiCallInputSummary {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (DISALLOWED_PROMPT_KEYS.has(k)) continue;
    out[k] = v;
  }
  return out as AiCallInputSummary;
}

/** Format elapsed timer as MM:SS for live active calls. */
export function formatLiveTimer(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/** Format completed duration cleanly (e.g. "0.6s", "4.8s", "1m 12s"). */
export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

export function elapsedSinceIso(startedAt: string, nowMs: number = Date.now()): number {
  const startMs = Date.parse(startedAt);
  if (!Number.isFinite(startMs)) return 0;
  return Math.max(0, nowMs - startMs);
}

export function formatCompactTokens(tokens: number | null | undefined): string {
  const n = Number(tokens ?? 0);
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  return n.toLocaleString('en-US');
}

export function formatCallSpendUsd(amount: number | string | null | undefined): string {
  const n = Number(amount ?? 0);
  if (!Number.isFinite(n) || n <= 0) return '$0.00';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n < 1) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(2)}`;
}

export function formatFileSizeBytes(bytes: number | undefined): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatToolLabel(tool: string): string {
  switch (tool) {
    case 'google_search':
      return 'Google Search grounding';
    case 'vision':
      return 'Image Vision';
    case 'pdf_document':
      return 'PDF Document';
    case 'text_analysis':
      return 'Text Analysis';
    case 'text_generation':
      return 'Text Generation';
    default:
      return tool.replace(/_/g, ' ');
  }
}

export function formatFieldLabel(field: string): string {
  switch (field) {
    case 'name':
      return 'Name';
    case 'birth_date':
      return 'Birth date';
    case 'birth_place':
      return 'Birth place';
    case 'death_date':
      return 'Death date';
    case 'death_place':
      return 'Death place';
    default:
      return field.replace(/_/g, ' ');
  }
}

export interface SharedDataSummary {
  chips: string[];
  privacyBadge: string | null;
}

/**
 * Convert prompt-free `input_summary` metadata into human-readable transparency chips.
 */
export function describeInputSummary(raw: AiCallInputSummary | undefined | null): SharedDataSummary {
  const s = stripDisallowedPromptFields(raw);
  const chips: string[] = [];
  let privacyBadge: string | null = null;

  if (s.targetType === 'uploaded_file' || s.fileName) {
    const size = formatFileSizeBytes(s.fileSizeBytes);
    const fileDesc = [s.fileName ?? 'Uploaded file', size ? `(${size})` : ''].filter(Boolean).join(' ');
    chips.push(`Attachment: ${fileDesc}`);
    if (s.mimeType) chips.push(`Type: ${s.mimeType}`);
    if (typeof s.treeContextPeopleCount === 'number') {
      chips.push(`Tree context: ${s.treeContextPeopleCount} people`);
    }
    if (s.userContextNoteIncluded) {
      chips.push('User context note: Included');
    }
    if (s.livingPeopleDetailsRedacted) {
      privacyBadge = 'Living people details redacted (names & links only)';
    }
  } else {
    const count = typeof s.personCount === 'number' && s.personCount > 0 ? s.personCount : 1;
    chips.push(`Target: ${count} deceased ancestor${count === 1 ? '' : 's'}`);
    if (Array.isArray(s.fieldsShared) && s.fieldsShared.length > 0) {
      chips.push(`Shared fields: ${s.fieldsShared.map(formatFieldLabel).join(', ')}`);
    }
    if (typeof s.livingPeopleExcluded === 'number') {
      privacyBadge = `${s.livingPeopleExcluded} living relative${s.livingPeopleExcluded === 1 ? '' : 's'} strictly excluded`;
    } else {
      privacyBadge = 'Living relatives strictly excluded';
    }
  }

  return { chips, privacyBadge };
}

export function shortCallId(id: string): string {
  if (id.length <= 12) return id;
  return `call_${id.slice(0, 4)}…${id.slice(-4)}`;
}

export function buildCallTimeline(call: AiCallLogEntry, nowMs: number = Date.now()): CallTimelineStep[] {
  const startLabel = formatClock(call.started_at);
  const isFile = call.feature === 'file_upload';
  const step1Label = isFile ? 'Staged' : 'Queued';
  const elapsed = isActiveAiCallStatus(call.status)
    ? `${formatLiveTimer(elapsedSinceIso(call.started_at, nowMs))}…`
    : formatDurationMs(call.duration_ms);

  if (call.status === 'queued') {
    return [
      { label: step1Label, detail: startLabel, state: 'active' },
      { label: 'Sending', detail: '—', state: 'pending' },
      { label: 'Response', detail: '—', state: 'pending' },
      { label: 'Result', detail: '—', state: 'pending' },
    ];
  }
  if (call.status === 'in_progress') {
    return [
      { label: step1Label, detail: startLabel, state: 'done' },
      { label: 'Sent', detail: startLabel, state: 'done' },
      { label: 'Running', detail: elapsed, state: 'active' },
      { label: 'Result', detail: '—', state: 'pending' },
    ];
  }
  if (call.status === 'retrying') {
    return [
      { label: step1Label, detail: startLabel, state: 'done' },
      { label: `Attempt ${Math.max(1, call.attempt_number - 1)}`, detail: call.http_status ? `HTTP ${call.http_status}` : 'Retry', state: 'warn' },
      { label: `Retry ${call.attempt_number}/${call.max_attempts}`, detail: elapsed, state: 'active' },
      { label: 'Result', detail: '—', state: 'pending' },
    ];
  }
  if (call.status === 'succeeded') {
    return [
      { label: step1Label, detail: startLabel, state: 'done' },
      { label: 'Sent', detail: startLabel, state: 'done' },
      { label: 'Responded', detail: call.http_status ? `HTTP ${call.http_status}` : 'OK', state: 'done' },
      {
        label: call.proposals_count > 0 ? `${call.proposals_count} proposal${call.proposals_count === 1 ? '' : 's'}` : 'Completed',
        detail: elapsed,
        state: 'done',
      },
    ];
  }
  if (call.status === 'cancelled') {
    return [
      { label: step1Label, detail: startLabel, state: 'done' },
      { label: 'Sent', detail: startLabel, state: 'done' },
      { label: 'Cancelled', detail: elapsed, state: 'warn' },
      { label: 'Closed', detail: '—', state: 'pending' },
    ];
  }
  return [
    { label: step1Label, detail: startLabel, state: 'done' },
    { label: 'Sent', detail: startLabel, state: 'done' },
    {
      label: call.status === 'timed_out' ? 'Timed out' : call.http_status ? `HTTP ${call.http_status}` : 'Failed',
      detail: elapsed,
      state: 'fail',
    },
    { label: 'Stopped', detail: '—', state: 'pending' },
  ];
}

function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toTimeString().slice(0, 8);
}

export function summarizeAiCalls(calls: AiCallLogEntry[], nowMs: number = Date.now()): AiCallLogSummary {
  const cutoff = nowMs - 30 * 24 * 60 * 60 * 1000;
  let active_count = 0;
  let running_count = 0;
  let retrying_count = 0;
  let total_30d = 0;
  let succeeded_30d = 0;
  let failed_30d = 0;
  let input_tokens_30d = 0;
  let output_tokens_30d = 0;
  let estimated_spend_usd_30d = 0;

  for (const c of calls) {
    if (isActiveAiCallStatus(c.status)) {
      active_count++;
      if (c.status === 'retrying') retrying_count++;
      else running_count++;
    }
    const ts = Date.parse(c.created_at);
    if (!Number.isFinite(ts) || ts >= cutoff) {
      total_30d++;
      if (c.status === 'succeeded') succeeded_30d++;
      if (c.status === 'failed' || c.status === 'timed_out') failed_30d++;
      input_tokens_30d += Math.max(0, Number(c.input_tokens) || 0);
      output_tokens_30d += Math.max(0, Number(c.output_tokens) || 0);
      estimated_spend_usd_30d += Math.max(0, Number(c.estimated_spend_usd) || 0);
    }
  }

  return {
    active_count,
    running_count,
    retrying_count,
    total_30d,
    succeeded_30d,
    failed_30d,
    input_tokens_30d,
    output_tokens_30d,
    estimated_spend_usd_30d: Math.round(estimated_spend_usd_30d * 1_000_000) / 1_000_000,
  };
}

export interface RealtimeChannelLike {
  on: (
    event: 'postgres_changes',
    filter: { event: '*'; schema: 'public'; table: 'ai_call_logs'; filter: string },
    callback: () => void,
  ) => RealtimeChannelLike;
  subscribe: () => RealtimeChannelLike;
}

export interface RealtimeClientLike<TChannel extends RealtimeChannelLike = RealtimeChannelLike> {
  channel: (name: string) => TChannel;
  removeChannel: (channel: TChannel) => unknown;
}

/**
 * Reference-counted Realtime multiplexer per userId.
 * Prevents `@supabase/supabase-js` from throwing
 * "cannot add postgres_changes callbacks ... after subscribe()" when multiple
 * components (e.g. App top-bar pill + Settings -> AI Calls panel) subscribe
 * concurrently or remount under React StrictMode.
 */
export function createAiCallsSubscriptionHub<TChannel extends RealtimeChannelLike>(
  getClient: () => RealtimeClientLike<TChannel> | null,
) {
  let seq = 0;
  const active = new Map<string, { channel: TChannel; listeners: Set<() => void> }>();

  return (userId: string, onChange: () => void): (() => void) => {
    const client = getClient();
    if (!client || !userId) return () => undefined;

    let entry = active.get(userId);
    if (!entry) {
      const listeners = new Set<() => void>();
      const channelName = `ai-call-logs-${userId}-${++seq}`;
      const channel = client.channel(channelName);
      channel.on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'ai_call_logs',
          filter: `user_id=eq.${userId}`,
        },
        () => {
          for (const listener of Array.from(listeners)) {
            try {
              listener();
            } catch {
              // Isolate individual listener errors so other subscribers still refresh
            }
          }
        },
      );
      channel.subscribe();
      entry = { channel, listeners };
      active.set(userId, entry);
    }

    entry.listeners.add(onChange);
    let disposed = false;

    return () => {
      if (disposed) return;
      disposed = true;
      const cur = active.get(userId);
      if (!cur) return;
      cur.listeners.delete(onChange);
      if (cur.listeners.size === 0) {
        active.delete(userId);
        void getClient()?.removeChannel(cur.channel);
      }
    };
  };
}

/**
 * Deterministic synthetic demo calls used only in Local / Sample mode (never real data).
 */
export function buildLocalDemoAiCalls(treeName = 'Sample Family Tree'): AiCallLogEntry[] {
  const now = Date.now();
  const iso = (offsetSec: number) => new Date(now - offsetSec * 1000).toISOString();
  return [
    {
      id: 'demo-call-0001-in-progress',
      tree_id: null,
      tree_name: treeName,
      feature: 'research',
      parent_job_id: 'demo-run-1',
      target_person_id: null,
      target_label: 'Arthur Vance (1888–1964)',
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      key_hint: 'AQ.…8c2d',
      tools_used: ['google_search'],
      status: 'in_progress',
      stage_label: 'Waiting for Google Gemini response with web search grounding…',
      attempt_number: 1,
      max_attempts: 3,
      http_status: null,
      input_tokens: 0,
      output_tokens: 0,
      estimated_spend_usd: 0,
      proposals_count: 0,
      input_summary: {
        targetType: 'deceased_ancestor',
        personCount: 1,
        livingPeopleExcluded: 14,
        fieldsShared: ['name', 'birth_date', 'birth_place'],
      },
      outcome_summary: null,
      error_code: null,
      error_message: null,
      started_at: iso(18),
      completed_at: null,
      duration_ms: null,
      created_at: iso(18),
      updated_at: iso(2),
    },
    {
      id: 'demo-call-0002-succeeded',
      tree_id: null,
      tree_name: treeName,
      feature: 'research',
      parent_job_id: 'demo-run-0',
      target_person_id: null,
      target_label: 'Eleanor Hayes (1892–1971)',
      provider: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      key_hint: 'sk-ant-…4f9a',
      tools_used: ['text_generation'],
      status: 'succeeded',
      stage_label: 'Completed',
      attempt_number: 1,
      max_attempts: 3,
      http_status: 200,
      input_tokens: 7210,
      output_tokens: 2200,
      estimated_spend_usd: 0.0412,
      proposals_count: 3,
      input_summary: {
        targetType: 'deceased_ancestor',
        personCount: 1,
        livingPeopleExcluded: 14,
        fieldsShared: ['name', 'birth_date', 'birth_place'],
      },
      outcome_summary: 'Generated 3 private research proposals for Eleanor Hayes. Tree unchanged until approved.',
      error_code: null,
      error_message: null,
      started_at: iso(7200),
      completed_at: iso(7195),
      duration_ms: 4820,
      created_at: iso(7200),
      updated_at: iso(7195),
    },
    {
      id: 'demo-call-0003-file-upload',
      tree_id: null,
      tree_name: treeName,
      feature: 'file_upload',
      parent_job_id: 'demo-session-1',
      target_person_id: null,
      target_label: 'family_portrait_1938.png',
      provider: 'openai',
      model: 'gpt-4o-mini',
      key_hint: 'sk-proj-…7e1b',
      tools_used: ['vision'],
      status: 'succeeded',
      stage_label: 'Completed',
      attempt_number: 1,
      max_attempts: 1,
      http_status: 200,
      input_tokens: 2980,
      output_tokens: 860,
      estimated_spend_usd: 0.0018,
      proposals_count: 2,
      input_summary: {
        targetType: 'uploaded_file',
        fileName: 'family_portrait_1938.png',
        mimeType: 'image/png',
        fileSizeBytes: 842000,
        treeContextPeopleCount: 24,
        livingPeopleDetailsRedacted: true,
        userContextNoteIncluded: false,
      },
      outcome_summary: 'Analyzed family_portrait_1938.png and generated 2 proposal(s). Tree unchanged until confirmed.',
      error_code: null,
      error_message: null,
      started_at: iso(86400),
      completed_at: iso(86397),
      duration_ms: 2410,
      created_at: iso(86400),
      updated_at: iso(86397),
    },
  ];
}
