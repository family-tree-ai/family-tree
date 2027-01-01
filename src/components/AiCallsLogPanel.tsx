import { useCallback, useEffect, useMemo, useState } from 'react';
import { AI_PROVIDERS, type AiProvider } from '../lib/aiKeys';
import {
  buildCallTimeline,
  buildLocalDemoAiCalls,
  describeInputSummary,
  elapsedSinceIso,
  formatCallSpendUsd,
  formatCompactTokens,
  formatDurationMs,
  formatLiveTimer,
  formatToolLabel,
  isActiveAiCallStatus,
  shortCallId,
  summarizeAiCalls,
  type AiCallFeature,
  type AiCallLogEntry,
  type AiCallLogSummary,
} from '../lib/aiCallLogs';
import { cloudStore } from '../data/cloudStore';
import { useLang } from '../lib/LangContext';
import { Icon } from './Icons';
import '../styles/ai-calls.css';

interface Props {
  userId?: string;
  isCloud: boolean;
  initialProviderFilter?: AiProvider | 'all';
  onActiveCountChange?: (count: number) => void;
  onOpenAiKeys: () => void;
  onOpenResearch?: () => void;
  onOpenUpload?: () => void;
}

type StatusFilter = 'all' | 'active' | 'succeeded' | 'failed_or_cancelled';

function providerName(id: AiProvider): string {
  return AI_PROVIDERS.find((p) => p.id === id)?.name ?? id;
}

export function AiCallsLogPanel({
  userId,
  isCloud,
  initialProviderFilter = 'all',
  onActiveCountChange,
  onOpenAiKeys,
  onOpenResearch,
  onOpenUpload,
}: Props) {
  const { lang, t } = useLang();
  const [calls, setCalls] = useState<AiCallLogEntry[]>([]);
  const [summary, setSummary] = useState<AiCallLogSummary>(() => summarizeAiCalls([]));
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [providerFilter, setProviderFilter] = useState<AiProvider | 'all'>(initialProviderFilter);
  const [featureFilter, setFeatureFilter] = useState<AiCallFeature | 'all'>('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mobileInspecting, setMobileInspecting] = useState(false);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setProviderFilter(initialProviderFilter);
  }, [initialProviderFilter]);

  const loadCalls = useCallback(async () => {
    if (!isCloud) {
      const demo = buildLocalDemoAiCalls();
      setCalls(demo);
      const sum = summarizeAiCalls(demo);
      setSummary(sum);
      onActiveCountChange?.(sum.active_count);
      setLoading(false);
      return;
    }
    const res = await cloudStore.listMyAiCalls({
      status: statusFilter,
      provider: providerFilter,
      feature: featureFilter,
      search,
      limit: 80,
    });
    setCalls(res.calls);
    setSummary(res.summary);
    onActiveCountChange?.(res.summary.active_count);
    setLoading(false);
  }, [isCloud, statusFilter, providerFilter, featureFilter, search, onActiveCountChange]);

  useEffect(() => {
    void loadCalls();
  }, [loadCalls]);

  // Realtime subscription + lightweight polling fallback ONLY while calls are active
  useEffect(() => {
    if (!isCloud || !userId) return;
    return cloudStore.subscribeMyAiCalls(userId, () => {
      void loadCalls();
    });
  }, [isCloud, userId, loadCalls]);

  useEffect(() => {
    if (!isCloud || summary.active_count <= 0) return;
    const id = window.setInterval(() => {
      void loadCalls();
    }, 3000);
    return () => window.clearInterval(id);
  }, [isCloud, summary.active_count, loadCalls]);

  // Live 1-second timer tick ONLY while active calls are present
  useEffect(() => {
    if (summary.active_count <= 0) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [summary.active_count]);

  const visibleCalls = useMemo(() => {
    if (isCloud) return calls;
    const q = search.trim().toLowerCase();
    return calls.filter((c) => {
      if (statusFilter === 'active' && !isActiveAiCallStatus(c.status)) return false;
      if (statusFilter === 'succeeded' && c.status !== 'succeeded') return false;
      if (statusFilter === 'failed_or_cancelled' && !['failed', 'cancelled', 'timed_out'].includes(c.status)) {
        return false;
      }
      if (providerFilter !== 'all' && c.provider !== providerFilter) return false;
      if (featureFilter !== 'all' && c.feature !== featureFilter) return false;
      if (q && !c.target_label.toLowerCase().includes(q) && !c.model.toLowerCase().includes(q) && !c.provider.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [isCloud, calls, statusFilter, providerFilter, featureFilter, search]);

  const activeCalls = useMemo(
    () => visibleCalls.filter((c) => isActiveAiCallStatus(c.status)),
    [visibleCalls],
  );

  const selectedCall = useMemo(() => {
    if (selectedId) {
      const found = visibleCalls.find((c) => c.id === selectedId);
      if (found) return found;
    }
    return visibleCalls[0] ?? null;
  }, [visibleCalls, selectedId]);

  const formatTime = (iso: string) => {
    try {
      return new Intl.DateTimeFormat(lang, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));
    } catch {
      return iso.slice(0, 16);
    }
  };

  const statusLabel = (c: AiCallLogEntry): string => {
    switch (c.status) {
      case 'queued':
        return t('aiCallsStatusQueued');
      case 'in_progress':
        return t('aiCallsStatusInProgress');
      case 'retrying':
        return t('aiCallsStatusRetrying', { n: String(c.attempt_number), max: String(c.max_attempts) });
      case 'succeeded':
        return t('aiCallsStatusSucceeded');
      case 'cancelled':
        return t('aiCallsStatusCancelled');
      case 'timed_out':
        return t('aiCallsStatusTimedOut');
      default:
        return c.http_status ? `${t('aiCallsStatusFailed')} (${c.http_status})` : t('aiCallsStatusFailed');
    }
  };

  const featureLabel = (f: AiCallFeature): string =>
    f === 'research' ? t('aiCallsFeatureResearch') : t('aiCallsFeatureUpload');

  const handleStopRun = async (call: AiCallLogEntry) => {
    if (!call.parent_job_id || call.feature !== 'research') return;
    setStoppingId(call.id);
    try {
      if (isCloud) {
        await cloudStore.stopResearchRun(call.parent_job_id);
        await loadCalls();
      } else {
        setCalls((cur) =>
          cur.map((c) =>
            c.id === call.id
              ? {
                  ...c,
                  status: 'cancelled',
                  stage_label: 'Cancelled by user',
                  completed_at: new Date().toISOString(),
                  duration_ms: elapsedSinceIso(c.started_at),
                }
              : c,
          ),
        );
      }
    } finally {
      setStoppingId(null);
    }
  };

  const primaryActive = activeCalls[0] ?? null;
  const totalTokens30d = summary.input_tokens_30d + summary.output_tokens_30d;

  return (
    <div className={`ai-calls-panel${mobileInspecting ? ' mobile-inspecting' : ''}`}>
      <div className="ai-calls-top-row">
        <p className="muted small" style={{ margin: 0 }}>{t('aiCallsSubtitle')}</p>
        <button type="button" className="btn tonal small" onClick={() => void loadCalls()}>
          <Icon name="refresh" size={16} />
          <span>{t('aiCallsRefresh')}</span>
        </button>
      </div>

      {/* Live In-Progress Banner */}
      {primaryActive && (
        <section className="ai-calls-live-banner" aria-live="polite">
          <div className="ai-calls-live-head">
            <div className="ai-calls-live-title">
              <span className={`ai-live-dot${primaryActive.status === 'retrying' ? ' warn' : ''}`} />
              <span>
                {t('aiCallsActiveBannerTitle', {
                  feature: featureLabel(primaryActive.feature),
                  target: primaryActive.target_label || providerName(primaryActive.provider),
                })}
              </span>
              <span className="ai-meta-pill">
                {providerName(primaryActive.provider)} · <span className="ai-mono">{primaryActive.model}</span>
              </span>
            </div>
            <div className="ai-calls-live-actions">
              <span className="ai-calls-timer" dir="ltr">
                {formatLiveTimer(elapsedSinceIso(primaryActive.started_at, nowMs))}
              </span>
              <button
                type="button"
                className="btn tonal small"
                onClick={() => {
                  setSelectedId(primaryActive.id);
                  setMobileInspecting(true);
                }}
              >
                {t('aiCallsInspectLive')}
              </button>
              {primaryActive.feature === 'research' && primaryActive.parent_job_id && (
                <button
                  type="button"
                  className="btn danger small"
                  disabled={stoppingId === primaryActive.id}
                  onClick={() => void handleStopRun(primaryActive)}
                >
                  {t('aiCallsStopRun')}
                </button>
              )}
            </div>
          </div>
          <div className="ai-calls-progress-track">
            <div className="ai-calls-progress-fill" />
          </div>
          <div className="ai-calls-live-foot">
            <span>
              <b>{primaryActive.stage_label || statusLabel(primaryActive)}</b> ({t('aiCallsAttemptLabel', { n: String(primaryActive.attempt_number), max: String(primaryActive.max_attempts) })})
            </span>
            {activeCalls.length > 1 && (
              <span>{t('aiCallsActiveMore', { n: String(activeCalls.length - 1) })}</span>
            )}
          </div>
        </section>
      )}

      {/* 30-Day KPI Summary Strip */}
      <div className="ai-calls-kpis">
        <div className="ai-calls-kpi">
          <span className="ai-calls-kpi-label">{t('aiCallsKpiActive')}</span>
          <span className="ai-calls-kpi-val">
            {summary.active_count > 0 && <span className="ai-live-dot sm" />}
            <span>{summary.active_count}</span>
            <small>
              {summary.active_count > 0
                ? t('aiCallsKpiActiveSub', {
                    running: String(summary.running_count),
                    retrying: String(summary.retrying_count),
                  })
                : t('aiCallsKpiAllQuiet')}
            </small>
          </span>
        </div>
        <div className="ai-calls-kpi">
          <span className="ai-calls-kpi-label">{t('aiCallsKpiTotal30d')}</span>
          <span className="ai-calls-kpi-val">
            <span>{summary.total_30d}</span>
            <small>
              {t('aiCallsKpiTotalSub', {
                ok: String(summary.succeeded_30d),
                fail: String(summary.failed_30d),
              })}
            </small>
          </span>
        </div>
        <div className="ai-calls-kpi">
          <span className="ai-calls-kpi-label">{t('aiCallsKpiTokens')}</span>
          <span className="ai-calls-kpi-val">
            <span dir="ltr">{formatCompactTokens(totalTokens30d)}</span>
            <small dir="ltr">
              {t('aiCallsKpiTokensSub', {
                in: formatCompactTokens(summary.input_tokens_30d),
                out: formatCompactTokens(summary.output_tokens_30d),
              })}
            </small>
          </span>
        </div>
        <div className="ai-calls-kpi">
          <span className="ai-calls-kpi-label">{t('aiCallsKpiSpend')}</span>
          <span className="ai-calls-kpi-val">
            <span dir="ltr">{formatCallSpendUsd(summary.estimated_spend_usd_30d)}</span>
            <small>{t('aiCallsKpiSpendSub')}</small>
          </span>
        </div>
      </div>

      {/* Filters */}
      <div className="ai-calls-filters">
        {([
          ['all', 'aiCallsFilterAll'],
          ['active', 'aiCallsFilterActive'],
          ['succeeded', 'aiCallsFilterSucceeded'],
          ['failed_or_cancelled', 'aiCallsFilterFailed'],
        ] as const).map(([key, labelKey]) => (
          <button
            key={key}
            type="button"
            className={`ai-calls-chip${statusFilter === key ? ' on' : ''}`}
            onClick={() => setStatusFilter(key)}
          >
            {t(labelKey)}
          </button>
        ))}

        <select
          className="ai-calls-select"
          value={providerFilter}
          onChange={(e) => setProviderFilter(e.target.value as AiProvider | 'all')}
          aria-label={t('aiCallsProviderLabel')}
        >
          <option value="all">{t('aiCallsFilterAllProviders')}</option>
          {AI_PROVIDERS.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>

        <select
          className="ai-calls-select"
          value={featureFilter}
          onChange={(e) => setFeatureFilter(e.target.value as AiCallFeature | 'all')}
          aria-label={t('aiCallsFilterAllFeatures')}
        >
          <option value="all">{t('aiCallsFilterAllFeatures')}</option>
          <option value="research">{t('aiCallsFeatureResearch')}</option>
          <option value="file_upload">{t('aiCallsFeatureUpload')}</option>
        </select>

        <label className="ai-calls-search">
          <Icon name="search" size={16} />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('aiCallsSearchPlaceholder')}
          />
        </label>
      </div>

      {/* Split-Pane List & Call Inspector */}
      {loading ? (
        <div className="ai-calls-empty">…</div>
      ) : visibleCalls.length === 0 ? (
        <div className="ai-calls-empty">
          <b>{t('aiCallsEmpty')}</b>
          <span className="small">{t('aiCallsEmptyHint')}</span>
        </div>
      ) : (
        <div className={`ai-calls-split${mobileInspecting ? ' mobile-inspecting' : ''}`}>
          <div className="ai-calls-list" role="listbox" aria-label={t('aiCallsTitle')}>
            {visibleCalls.map((c) => {
              const live = isActiveAiCallStatus(c.status);
              const selected = selectedCall?.id === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={`ai-call-row${selected ? ' selected' : ''}`}
                  onClick={() => {
                    setSelectedId(c.id);
                    setMobileInspecting(true);
                  }}
                >
                  <div className="ai-call-row-top">
                    <div className="ai-call-row-left">
                      <span className={`ai-status-pill st-${c.status}`}>
                        {live && <span className={`ai-live-dot sm${c.status === 'retrying' ? ' warn' : ''}`} />}
                        <span>{statusLabel(c)}</span>
                      </span>
                      <span className="ai-call-target">{c.target_label || featureLabel(c.feature)}</span>
                    </div>
                    <span className="muted small" dir="ltr">{formatTime(c.created_at)}</span>
                  </div>

                  <div className="ai-call-row-mid">
                    <span className="ai-meta-pill">{featureLabel(c.feature)}</span>
                    <span className="ai-meta-pill">{providerName(c.provider)}</span>
                    {c.model && <span className="ai-mono" dir="ltr">{c.model}</span>}
                  </div>

                  <div className="ai-call-row-foot">
                    {live ? (
                      <span className={c.status === 'retrying' ? 'ai-call-stage-warn' : 'ai-call-stage-live'}>
                        {c.stage_label || statusLabel(c)}
                      </span>
                    ) : c.proposals_count > 0 ? (
                      <span>{t('aiCallsProposalsCount', { n: String(c.proposals_count) })}</span>
                    ) : (
                      <span>{c.http_status ? `HTTP ${c.http_status}` : c.stage_label || statusLabel(c)}</span>
                    )}
                    <span className="ai-mono" dir="ltr">
                      {live
                        ? formatLiveTimer(elapsedSinceIso(c.started_at, nowMs))
                        : `${formatDurationMs(c.duration_ms)} · ${formatCallSpendUsd(c.estimated_spend_usd)}`}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {selectedCall && (() => {
            const live = isActiveAiCallStatus(selectedCall.status);
            const timeline = buildCallTimeline(selectedCall, nowMs);
            const shared = describeInputSummary(selectedCall.input_summary);
            const isErr = selectedCall.status === 'failed' || selectedCall.status === 'timed_out';
            const outcomeText =
              selectedCall.outcome_summary ||
              selectedCall.error_message ||
              (live ? selectedCall.stage_label || t('aiCallsPendingResponse') : statusLabel(selectedCall));

            return (
              <aside className="ai-call-inspector" aria-label={t('aiCallsMetadataTitle')}>
                <div className="ai-insp-back">
                  <button
                    type="button"
                    className="btn ghost small"
                    onClick={() => setMobileInspecting(false)}
                  >
                    <Icon name="arrowBack" size={16} />
                    <span>{t('aiCallsBackToList')}</span>
                  </button>
                  <span className="ai-mono muted" dir="ltr">{shortCallId(selectedCall.id)}</span>
                </div>

                <div className="ai-insp-head">
                  <div>
                    <span className={`ai-status-pill st-${selectedCall.status}`}>
                      {live && <span className={`ai-live-dot sm${selectedCall.status === 'retrying' ? ' warn' : ''}`} />}
                      <span>{statusLabel(selectedCall)}</span>
                    </span>
                    <h4>{selectedCall.target_label || featureLabel(selectedCall.feature)}</h4>
                    <div className="ai-insp-sub">
                      <span>{featureLabel(selectedCall.feature)}</span>
                      {selectedCall.tree_name && (
                        <>
                          <span>·</span>
                          <span>{selectedCall.tree_name}</span>
                        </>
                      )}
                      <span>·</span>
                      <span className="ai-mono" dir="ltr">{shortCallId(selectedCall.id)}</span>
                    </div>
                  </div>
                  {selectedCall.proposals_count > 0 ? (
                    <span className="ai-meta-pill gold">
                      {t('aiCallsProposalsCount', { n: String(selectedCall.proposals_count) })}
                    </span>
                  ) : selectedCall.http_status ? (
                    <span className="ai-meta-pill ai-mono" dir="ltr">HTTP {selectedCall.http_status}</span>
                  ) : null}
                </div>

                {/* Lifecycle Timeline */}
                <div className="ai-timeline">
                  {timeline.map((step, idx) => (
                    <div key={idx} className={`ai-tl-step ${step.state}`}>
                      <div className="ai-tl-head">
                        <span className="ai-tl-dot">
                          {step.state === 'done' ? '✓' : step.state === 'fail' || step.state === 'warn' ? '!' : step.state === 'active' ? '•' : ''}
                        </span>
                        <span>{step.label}</span>
                      </div>
                      <span className="ai-tl-detail" dir="ltr">{step.detail}</span>
                    </div>
                  ))}
                </div>

                {/* Provider & Call Metadata */}
                <section className="ai-insp-card">
                  <div className="ai-insp-card-title">
                    <span>{t('aiCallsMetadataTitle')}</span>
                    <span className="ai-mono">
                      {t('aiCallsAttemptLabel', {
                        n: String(selectedCall.attempt_number),
                        max: String(selectedCall.max_attempts),
                      })}
                    </span>
                  </div>
                  <div className="ai-kv-grid">
                    <div className="ai-kv">
                      <span className="ai-kv-k">{t('aiCallsProviderLabel')}</span>
                      <span className="ai-kv-v">{providerName(selectedCall.provider)}</span>
                    </div>
                    <div className="ai-kv">
                      <span className="ai-kv-k">{t('aiCallsModelLabel')}</span>
                      <span className="ai-kv-v ai-mono" dir="ltr">{selectedCall.model || '—'}</span>
                    </div>
                    <div className="ai-kv">
                      <span className="ai-kv-k">{t('aiCallsKeyLabel')}</span>
                      <span className="ai-kv-v ai-mono" dir="ltr">
                        {selectedCall.key_hint ? `${selectedCall.key_hint} (Vault)` : 'Vault'}
                      </span>
                    </div>
                    <div className="ai-kv">
                      <span className="ai-kv-k">{t('aiCallsToolsLabel')}</span>
                      <span className="ai-kv-v">
                        {selectedCall.tools_used?.length
                          ? selectedCall.tools_used.map(formatToolLabel).join(', ')
                          : '—'}
                      </span>
                    </div>
                    <div className="ai-kv">
                      <span className="ai-kv-k">{t('aiCallsStartedLabel')}</span>
                      <span className="ai-kv-v" dir="ltr">{formatTime(selectedCall.started_at)}</span>
                    </div>
                    <div className="ai-kv">
                      <span className="ai-kv-k">{t('aiCallsDurationHttpLabel')}</span>
                      <span className="ai-kv-v ai-mono" dir="ltr">
                        {live
                          ? formatLiveTimer(elapsedSinceIso(selectedCall.started_at, nowMs))
                          : formatDurationMs(selectedCall.duration_ms)}
                        {selectedCall.http_status ? ` · HTTP ${selectedCall.http_status}` : ''}
                      </span>
                    </div>
                  </div>
                </section>

                {/* Prompt-Free Transparency: What Data Was Shared */}
                <section className="ai-insp-card">
                  <div className="ai-insp-card-title">
                    <span>{t('aiCallsSharedTitle')}</span>
                    <span style={{ color: 'var(--accent)', textTransform: 'none', letterSpacing: 0 }}>
                      {t('aiCallsSharedBadge')}
                    </span>
                  </div>
                  <div className="ai-privacy-chips">
                    {shared.chips.map((ch, i) => (
                      <span key={i} className="ai-meta-pill">{ch}</span>
                    ))}
                    {shared.privacyBadge && (
                      <span className="ai-privacy-ok">✓ {shared.privacyBadge}</span>
                    )}
                  </div>
                  <div className="ai-prompt-lock">
                    <div className="ai-prompt-lock-ico">
                      <Icon name="lock" size={14} />
                    </div>
                    <div>
                      <b>{t('aiCallsPromptHiddenTitle')}</b> {t('aiCallsPromptHiddenBody')}
                    </div>
                  </div>
                </section>

                {/* Usage & Outcome */}
                <section className="ai-insp-card">
                  <div className="ai-insp-card-title">
                    <span>{t('aiCallsUsageTitle')}</span>
                    <span className="ai-mono" dir="ltr">
                      {live ? '…' : formatCallSpendUsd(selectedCall.estimated_spend_usd)}
                    </span>
                  </div>
                  <div className="ai-kv-grid">
                    <div className="ai-kv">
                      <span className="ai-kv-k">{t('aiCallsTokensLabel')}</span>
                      <span className="ai-kv-v ai-mono" dir="ltr">
                        {live
                          ? t('aiCallsPendingResponse')
                          : `${formatCompactTokens(selectedCall.input_tokens)} in / ${formatCompactTokens(selectedCall.output_tokens)} out`}
                      </span>
                    </div>
                    <div className="ai-kv">
                      <span className="ai-kv-k">{t('aiCallsEstSpendLabel')}</span>
                      <span className="ai-kv-v ai-mono" dir="ltr">
                        {live ? '…' : formatCallSpendUsd(selectedCall.estimated_spend_usd)}
                      </span>
                    </div>
                  </div>
                  <div className={`ai-outcome-box${isErr ? ' error' : ''}`}>
                    {outcomeText}
                  </div>
                </section>

                <div className="ai-insp-actions">
                  {live && selectedCall.feature === 'research' && selectedCall.parent_job_id && (
                    <button
                      type="button"
                      className="btn danger small"
                      disabled={stoppingId === selectedCall.id}
                      onClick={() => void handleStopRun(selectedCall)}
                    >
                      {t('aiCallsStopRun')}
                    </button>
                  )}
                  {!live && selectedCall.feature === 'research' && selectedCall.proposals_count > 0 && onOpenResearch && (
                    <button type="button" className="btn primary small" onClick={onOpenResearch}>
                      {t('aiCallsOpenProposals')}
                    </button>
                  )}
                  {!live && selectedCall.feature === 'file_upload' && onOpenUpload && (
                    <button type="button" className="btn primary small" onClick={onOpenUpload}>
                      {t('aiCallsOpenUpload')}
                    </button>
                  )}
                  <button type="button" className="btn tonal small" onClick={onOpenAiKeys}>
                    {t('aiCallsOpenAiKeys')}
                  </button>
                </div>
              </aside>
            );
          })()}
        </div>
      )}
    </div>
  );
}
