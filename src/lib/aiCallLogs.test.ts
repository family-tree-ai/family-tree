import { describe, expect, it } from 'vitest';
import {
  buildCallTimeline,
  buildLocalDemoAiCalls,
  createAiCallsSubscriptionHub,
  describeInputSummary,
  elapsedSinceIso,
  formatCallSpendUsd,
  formatCompactTokens,
  formatDurationMs,
  formatLiveTimer,
  formatToolLabel,
  isActiveAiCallStatus,
  shortCallId,
  stripDisallowedPromptFields,
  summarizeAiCalls,
  type AiCallLogEntry,
  type RealtimeChannelLike,
} from './aiCallLogs';

describe('aiCallLogs helpers (Issue #103)', () => {
  it('identifies active vs terminal AI call statuses accurately', () => {
    expect(isActiveAiCallStatus('queued')).toBe(true);
    expect(isActiveAiCallStatus('in_progress')).toBe(true);
    expect(isActiveAiCallStatus('retrying')).toBe(true);
    expect(isActiveAiCallStatus('succeeded')).toBe(false);
    expect(isActiveAiCallStatus('failed')).toBe(false);
    expect(isActiveAiCallStatus('cancelled')).toBe(false);
    expect(isActiveAiCallStatus('timed_out')).toBe(false);
  });

  it('strictly strips any disallowed prompt, template, raw payload, or key fields', () => {
    const dirty = {
      targetType: 'deceased_ancestor',
      personCount: 1,
      livingPeopleExcluded: 12,
      fieldsShared: ['name', 'birth_date'],
      prompt: 'SECRET SYSTEM PROMPT DO NOT LEAK',
      system_prompt: 'INTERNAL INSTRUCTIONS',
      systemInstruction: 'HIDDEN',
      renderedPrompt: 'RENDERED',
      template_body: 'TEMPLATE',
      messages: [{ role: 'system', content: 'SECRET' }],
      contents: [{ parts: [{ text: 'SECRET' }] }],
      raw_request: { body: 'SECRET' },
      api_key: 'sk-ant-secret123456',
    };

    const cleaned = stripDisallowedPromptFields(dirty);
    expect(cleaned).toEqual({
      targetType: 'deceased_ancestor',
      personCount: 1,
      livingPeopleExcluded: 12,
      fieldsShared: ['name', 'birth_date'],
    });
    const serialized = JSON.stringify(cleaned);
    expect(serialized).not.toContain('SECRET');
    expect(serialized).not.toContain('INTERNAL');
    expect(serialized).not.toContain('sk-ant-');
  });

  it('formats prompt-free shared data summaries for both research and file upload calls', () => {
    const resSummary = describeInputSummary({
      targetType: 'deceased_ancestor',
      personCount: 1,
      livingPeopleExcluded: 9,
      fieldsShared: ['name', 'birth_date', 'birth_place'],
    });
    expect(resSummary.chips).toContain('Target: 1 deceased ancestor');
    expect(resSummary.chips).toContain('Shared fields: Name, Birth date, Birth place');
    expect(resSummary.privacyBadge).toBe('9 living relatives strictly excluded');

    const fileSummary = describeInputSummary({
      targetType: 'uploaded_file',
      fileName: '1924_marriage.jpg',
      mimeType: 'image/jpeg',
      fileSizeBytes: 842_000,
      treeContextPeopleCount: 32,
      livingPeopleDetailsRedacted: true,
      userContextNoteIncluded: true,
    });
    expect(fileSummary.chips).toContain('Attachment: 1924_marriage.jpg (822 KB)');
    expect(fileSummary.chips).toContain('Tree context: 32 people');
    expect(fileSummary.chips).toContain('User context note: Included');
    expect(fileSummary.privacyBadge).toBe('Living people details redacted (names & links only)');
  });

  it('formats timers, durations, tokens, spend, tools, and short IDs', () => {
    expect(formatLiveTimer(0)).toBe('00:00');
    expect(formatLiveTimer(18_400)).toBe('00:18');
    expect(formatLiveTimer(125_000)).toBe('02:05');

    expect(formatDurationMs(null)).toBe('—');
    expect(formatDurationMs(640)).toBe('640ms');
    expect(formatDurationMs(4820)).toBe('4.8s');
    expect(formatDurationMs(72_000)).toBe('1m 12s');

    expect(formatCompactTokens(0)).toBe('0');
    expect(formatCompactTokens(9410)).toBe('9,410');
    expect(formatCompactTokens(142_800)).toBe('142.8k');
    expect(formatCompactTokens(1_500_000)).toBe('1.5M');

    expect(formatCallSpendUsd(0)).toBe('$0.00');
    expect(formatCallSpendUsd(0.0018)).toBe('$0.0018');
    expect(formatCallSpendUsd(0.0412)).toBe('$0.041');
    expect(formatCallSpendUsd(1.25)).toBe('$1.25');

    expect(formatToolLabel('google_search')).toBe('Google Search grounding');
    expect(formatToolLabel('vision')).toBe('Image Vision');
    expect(shortCallId('9f3a1111-2222-3333-4444-55556666e12c')).toBe('call_9f3a…e12c');
  });

  it('builds lifecycle timelines for active, retrying, succeeded, failed, and cancelled calls', () => {
    const base = buildLocalDemoAiCalls()[0];
    const now = Date.parse(base.started_at) + 18_000;

    const liveSteps = buildCallTimeline(base, now);
    expect(liveSteps).toHaveLength(4);
    expect(liveSteps[2].state).toBe('active');
    expect(liveSteps[2].detail).toBe('00:18…');

    const retryCall: AiCallLogEntry = {
      ...base,
      status: 'retrying',
      attempt_number: 2,
      max_attempts: 3,
      http_status: 429,
    };
    const retrySteps = buildCallTimeline(retryCall, now);
    expect(retrySteps[1].state).toBe('warn');
    expect(retrySteps[1].detail).toBe('HTTP 429');
    expect(retrySteps[2].state).toBe('active');

    const failedCall: AiCallLogEntry = {
      ...base,
      status: 'failed',
      http_status: 401,
      duration_ms: 600,
    };
    const failSteps = buildCallTimeline(failedCall, now);
    expect(failSteps[2].state).toBe('fail');
    expect(failSteps[2].label).toBe('HTTP 401');

    const okCall = buildLocalDemoAiCalls()[1];
    const okSteps = buildCallTimeline(okCall, now);
    expect(okSteps.every((s) => s.state === 'done')).toBe(true);
    expect(okSteps[3].label).toBe('3 proposals');
  });

  it('aggregates active count, 30-day totals, tokens, and spend cleanly', () => {
    const demo = buildLocalDemoAiCalls();
    const summary = summarizeAiCalls(demo);
    expect(summary.active_count).toBe(1);
    expect(summary.running_count).toBe(1);
    expect(summary.retrying_count).toBe(0);
    expect(summary.total_30d).toBe(3);
    expect(summary.succeeded_30d).toBe(2);
    expect(summary.failed_30d).toBe(0);
    expect(summary.input_tokens_30d).toBe(7210 + 2980);
    expect(summary.output_tokens_30d).toBe(2200 + 860);
    expect(summary.estimated_spend_usd_30d).toBeCloseTo(0.043, 5);
  });

  it('computes safe non-negative elapsed time from ISO timestamps', () => {
    const start = '2027-01-01T12:00:00.000Z';
    expect(elapsedSinceIso(start, Date.parse('2027-01-01T12:00:15.000Z'))).toBe(15_000);
    expect(elapsedSinceIso(start, Date.parse('2027-01-01T11:59:00.000Z'))).toBe(0);
    expect(elapsedSinceIso('not-a-date')).toBe(0);
  });

  it('multiplexes concurrent Realtime subscribers on one channel without calling .on() after .subscribe()', () => {
    const channels = new Map<string, { subscribed: boolean; callback?: () => void; removed: boolean }>();
    const createdNames: string[] = [];

    const mockClient = {
      channel(name: string): RealtimeChannelLike {
        if (!channels.has(name)) {
          channels.set(name, { subscribed: false, removed: false });
          createdNames.push(name);
        }
        const state = channels.get(name)!;
        const ch: RealtimeChannelLike = {
          on(_event, _filter, cb) {
            if (state.subscribed) {
              throw new Error(`cannot add postgres_changes callbacks for realtime:${name} after subscribe()`);
            }
            state.callback = cb;
            return ch;
          },
          subscribe() {
            state.subscribed = true;
            return ch;
          },
        };
        return ch;
      },
      removeChannel(ch: RealtimeChannelLike) {
        const last = createdNames[createdNames.length - 1];
        if (last && ch) channels.get(last)!.removed = true;
      },
    };

    const subscribe = createAiCallsSubscriptionHub(() => mockClient);
    let hitsA = 0;
    let hitsB = 0;

    // Two concurrent subscribers (e.g., App top-bar pill + SettingsModal -> AI Calls)
    const unsubA = subscribe('user-1', () => { hitsA += 1; });
    const unsubB = subscribe('user-1', () => { hitsB += 1; });

    expect(createdNames).toHaveLength(1);
    const firstChannel = channels.get(createdNames[0])!;
    expect(firstChannel.subscribed).toBe(true);
    expect(firstChannel.removed).toBe(false);

    // Firing one Realtime event notifies both subscribers
    firstChannel.callback?.();
    expect(hitsA).toBe(1);
    expect(hitsB).toBe(1);

    // Unsubscribing one subscriber keeps the shared channel alive
    unsubA();
    expect(firstChannel.removed).toBe(false);
    firstChannel.callback?.();
    expect(hitsA).toBe(1);
    expect(hitsB).toBe(2);

    // Unsubscribing the last subscriber removes the channel cleanly
    unsubB();
    expect(firstChannel.removed).toBe(true);

    // Re-subscribing later allocates a fresh unique channel name
    const unsubC = subscribe('user-1', () => undefined);
    expect(createdNames).toHaveLength(2);
    expect(createdNames[1]).not.toBe(createdNames[0]);
    unsubC();
  });
});
