import { useEffect, useState } from 'react';
import { AI_PROVIDERS } from '../lib/aiKeys';
import { elapsedSinceIso, formatLiveTimer, type AiCallLogEntry } from '../lib/aiCallLogs';
import { useLang } from '../lib/LangContext';
import '../styles/ai-calls.css';

interface Props {
  count: number;
  calls: AiCallLogEntry[];
  onOpenLog: () => void;
}

/**
 * Unobtrusive inline top-bar indicator shown ONLY while 1+ BYOK AI calls
 * are queued, in progress, or retrying (zero FABs).
 */
export function ActiveAiCallsPill({ count, calls, onOpenLog }: Props) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (count <= 0) {
      setOpen(false);
      return;
    }
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [count]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (count <= 0) return null;

  const hasRetryingOnly = calls.length > 0 && calls.every((c) => c.status === 'retrying');
  const pillLabel = count === 1 ? t('aiCallsActivePillOne') : t('aiCallsActivePill', { n: String(count) });

  return (
    <div className="ai-live-wrap">
      <button
        type="button"
        className="ai-live-pill"
        aria-expanded={open}
        aria-label={pillLabel}
        title={pillLabel}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={`ai-live-dot sm${hasRetryingOnly ? ' warn' : ''}`} />
        <span className="ai-live-pill-text">{pillLabel}</span>
      </button>

      {open && (
        <>
          <div className="ai-live-scrim" onClick={() => setOpen(false)} />
          <div className="ai-live-pop" role="dialog" aria-label={t('aiCallsPopoverTitle', { n: String(count) })}>
            <div className="ai-live-pop-head">
              <span className="ai-live-pop-title">
                <span className={`ai-live-dot sm${hasRetryingOnly ? ' warn' : ''}`} />
                <span>{t('aiCallsPopoverTitle', { n: String(count) })}</span>
              </span>
              <span className="ai-meta-pill">BYOK</span>
            </div>

            {calls.slice(0, 3).map((c) => {
              const pName = AI_PROVIDERS.find((p) => p.id === c.provider)?.modelLabel ?? c.provider;
              const isRetrying = c.status === 'retrying';
              return (
                <div key={c.id} className="ai-live-pop-item">
                  <div className="ai-live-pop-item-top">
                    <span className="ai-live-pop-item-target">{c.target_label || pName}</span>
                    <span className={`ai-status-pill st-${c.status}`}>
                      {isRetrying
                        ? t('aiCallsStatusRetrying', { n: String(c.attempt_number), max: String(c.max_attempts) })
                        : t('aiCallsStatusInProgress')}
                    </span>
                  </div>
                  <div className="ai-live-pop-item-meta">
                    <span>
                      {c.feature === 'research' ? t('aiCallsFeatureResearch') : t('aiCallsFeatureUpload')} · {pName}
                    </span>
                    <span className="ai-mono" dir="ltr">
                      {formatLiveTimer(elapsedSinceIso(c.started_at, nowMs))}
                    </span>
                  </div>
                  <div className="ai-calls-progress-track">
                    <div className="ai-calls-progress-fill" />
                  </div>
                  {c.stage_label && (
                    <div className="muted small" style={{ fontSize: 11 }}>{c.stage_label}</div>
                  )}
                </div>
              );
            })}

            <div className="ai-live-pop-foot">
              <span className="muted small" style={{ fontSize: 11 }}>{t('aiCallsPromptsNeverShown')}</span>
              <button
                type="button"
                className="btn primary small"
                onClick={() => {
                  setOpen(false);
                  onOpenLog();
                }}
              >
                {t('aiCallsOpenLog')}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
