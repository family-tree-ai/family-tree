import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FamilyData } from '../types';
import { AI_PROVIDERS, formatUsd, type AiProvider } from '../lib/aiKeys';
import { filterResearchTargets, type ResearchScope } from '../lib/researchEngine';
import { mergeMultiModelProposals } from '../lib/proposalMerge';
import { formatAbuseError } from '../lib/quotas';
import type { ResearchJobEntry, ResearchProposalEntry, UserApiKey } from '../lib/supabase';
import { cloudStore } from '../data/cloudStore';
import { useLang } from '../lib/LangContext';
import { Icon } from './Icons';

interface Props {
  data: FamilyData;
  currentPersonId?: string;
  onOpenAiKeys: () => void;
  onOpenAiCalls?: () => void;
  onSuggestionSubmitted?: () => void;
  onClose: () => void;
}

export function ResearchRunnerModal({ data, currentPersonId, onOpenAiKeys, onOpenAiCalls, onSuggestionSubmitted, onClose }: Props) {
  const { lang, t } = useLang();
  const [scope, setScope] = useState<ResearchScope>(currentPersonId ? 'person' : 'tree');
  const [keys, setKeys] = useState<UserApiKey[]>([]);
  const [selectedProviders, setSelectedProviders] = useState<AiProvider[]>([]);
  const [runs, setRuns] = useState<ResearchJobEntry[]>([]);
  const [proposals, setProposals] = useState<ResearchProposalEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');

  const loadAll = useCallback(async () => {
    const [k, r, p] = await Promise.all([
      cloudStore.listUserApiKeys(),
      cloudStore.listMyResearchRuns(),
      cloudStore.listMyResearchProposals(),
    ]);
    setKeys(k);
    setRuns(r);
    setProposals(p);
    setSelectedProviders((cur) => {
      if (cur.length > 0) return cur.filter((id) => k.some((row) => row.provider === id));
      return k.filter((row) => row.use_by_default).map((row) => row.provider);
    });
  }, []);

  useEffect(() => {
    loadAll();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [loadAll, onClose]);

  const preview = useMemo(
    () => filterResearchTargets(data, scope, currentPersonId),
    [data, scope, currentPersonId],
  );
  const mergedProposals = useMemo(
    () => mergeMultiModelProposals(proposals, runs),
    [proposals, runs],
  );

  const toggleProvider = (id: AiProvider) => {
    setSelectedProviders((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  };

  const handleStart = async () => {
    if (!selectedProviders.length) return;
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      for (const provider of selectedProviders) {
        await cloudStore.startResearchRun({
          scope,
          personId: scope === 'tree' ? null : currentPersonId ?? null,
          provider,
        });
      }
      await loadAll();
      setMsg(t('researchRunStarted'));
    } catch (e) {
      setErr(formatAbuseError(e, t));
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async (runId: string) => {
    setBusy(true);
    setErr('');
    try {
      await cloudStore.stopResearchRun(runId);
      await loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitProposal = async (proposalId: string) => {
    setBusy(true);
    setErr('');
    try {
      await cloudStore.submitProposalAsSuggestion(proposalId);
      await loadAll();
      onSuggestionSubmitted?.();
      setMsg(t('researchProposalSubmitted'));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleDismissProposal = async (proposalId: string) => {
    setBusy(true);
    setErr('');
    try {
      await cloudStore.dismissResearchProposal(proposalId);
      setProposals((cur) => cur.filter((p) => p.id !== proposalId));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const formatTime = (iso: string) => {
    try {
      return new Intl.DateTimeFormat(lang, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));
    } catch {
      return iso.slice(0, 16);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal sysadmin-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={t('researchRunnerTitle')}>
        <div className="settings-head">
          <div>
            <h2>{t('researchRunnerTitle')}</h2>
            <p className="muted small" style={{ margin: 0 }}>{t('researchRunnerSubtitle')}</p>
          </div>
          <button type="button" className="icon-btn big" onClick={onClose} aria-label={t('close')}>
            <Icon name="close" />
          </button>
        </div>

        {/* New Research Run */}
        <section className="backup-card">
          <h3>{t('researchNewRun')}</h3>
          <div className="segmented wrap">
            {currentPersonId && (
              <button type="button" className={`seg${scope === 'person' ? ' on' : ''}`} onClick={() => setScope('person')}>
                {t('researchScopePerson')}
              </button>
            )}
            {currentPersonId && (
              <button type="button" className={`seg${scope === 'branch' ? ' on' : ''}`} onClick={() => setScope('branch')}>
                {t('researchScopeBranch')}
              </button>
            )}
            <button type="button" className={`seg${scope === 'tree' ? ' on' : ''}`} onClick={() => setScope('tree')}>
              {t('researchScopeTree')}
            </button>
          </div>

          <div className="ai-keys-notice">
            {t('researchPrivacyGuard', {
              deceased: String(preview.targets.length),
              living: String(preview.excludedLivingCount),
            })}
          </div>

          {keys.length === 0 ? (
            <div className="ai-key-actions">
              <span className="muted small">{t('researchNoKeys')}</span>
              <button
                type="button"
                className="btn tonal small"
                onClick={() => {
                  onClose();
                  onOpenAiKeys();
                }}
              >
                {t('aiKeysTitle')}
              </button>
            </div>
          ) : (
            <>
              <div className="ai-key-default-checks">
                {AI_PROVIDERS.filter((p) => keys.some((k) => k.provider === p.id)).map((p) => (
                  <label key={p.id} className="ai-key-check">
                    <input
                      type="checkbox"
                      checked={selectedProviders.includes(p.id)}
                      disabled={busy}
                      onChange={() => toggleProvider(p.id)}
                    />
                    <span>{p.name}</span>
                  </label>
                ))}
              </div>
              <div>
                <button
                  type="button"
                  className="btn primary small"
                  disabled={busy || selectedProviders.length === 0}
                  onClick={handleStart}
                >
                  {t('researchStartBtn')}
                </button>
              </div>
            </>
          )}

          {err && <p className="error">{err}</p>}
          {msg && <p className="ai-key-ok">{msg}</p>}
        </section>

        {/* Live Run Progress */}
        {runs.length > 0 && (
          <section className="backup-card">
            <div className="sysadmin-bar">
              <h3>{t('researchRunsTitle')}</h3>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {onOpenAiCalls && (
                  <button
                    type="button"
                    className="btn ghost small"
                    onClick={() => {
                      onClose();
                      onOpenAiCalls();
                    }}
                  >
                    {t('aiCallsViewLogLink')}
                  </button>
                )}
                <button type="button" className="btn tonal small" disabled={busy} onClick={loadAll}>
                  {t('sysAdminRefresh')}
                </button>
              </div>
            </div>
            <div className="sysadmin-log-list">
              {runs.map((r) => (
                <div key={r.id} className="sysadmin-log-row">
                  <div className="sysadmin-log-head">
                    <span className={`sev-pill${r.status === 'failed' ? ' sev-error' : r.status === 'cancelled' ? ' sev-warn' : ''}`}>
                      {r.status}
                    </span>
                    <code dir="ltr">{r.provider} · {r.scope ?? 'person'}</code>
                    <span className="muted small">{r.progress_pct ?? 0}%</span>
                    <span className="muted small">{formatUsd(r.estimated_spend_usd)}</span>
                    <span className="muted small" dir="ltr">{formatTime(r.created_at)}</span>
                    {(r.status === 'queued' || r.status === 'running') && (
                      <button type="button" className="btn ghost small" disabled={busy} onClick={() => handleStop(r.id)}>
                        {t('researchStopBtn')}
                      </button>
                    )}
                  </div>
                  <div className="research-progress-track">
                    <div className="research-progress-fill" style={{ width: `${r.progress_pct ?? 0}%` }} />
                  </div>
                  {(r.activity_log ?? []).slice(-3).map((entry, idx) => (
                    <span key={idx} className="muted small" dir="ltr">{entry.message}</span>
                  ))}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Private Proposals (with Multi-Model Cross-Checking & Merging) */}
        <section className="backup-card">
          <h3>{t('researchProposalsTitle')} ({mergedProposals.length})</h3>
          <p className="muted small" style={{ margin: 0 }}>{t('researchProposalsPrivateHint')}</p>
          {mergedProposals.length === 0 ? (
            <p className="muted small" style={{ margin: 0 }}>{t('researchNoProposals')}</p>
          ) : (
            <div className="sysadmin-log-list">
              {mergedProposals.map((group) => {
                if (group.agreement === 'conflict') {
                  return (
                    <div key={group.key} className="sysadmin-log-row sev-warn">
                      <div className="sysadmin-log-head">
                        <span className="sev-pill sev-warn">{t('researchConflictBadge')}</span>
                        <span className="muted small" dir="ltr">{group.providers.join(' vs ')}</span>
                      </div>
                      <div className="conflict-grid">
                        {group.items.map((p) => (
                          <div key={p.id} className="conflict-option">
                            <div className="sysadmin-log-head">
                              {p.confidence_score != null && <span className="role-chip">{p.confidence_score}%</span>}
                              <b>{p.proposal.summary || 'Proposal'}</b>
                            </div>
                            {p.proposal.sourceQuote && <p className="muted small" style={{ margin: 0 }}>“{p.proposal.sourceQuote}”</p>}
                            <div className="ai-key-actions">
                              {p.status === 'draft' && (
                                <>
                                  <button type="button" className="btn primary small" disabled={busy} onClick={() => handleSubmitProposal(p.id)}>
                                    {t('researchSubmitSuggestion')}
                                  </button>
                                  <button type="button" className="btn ghost small" disabled={busy} onClick={() => handleDismissProposal(p.id)}>
                                    {t('researchDismiss')}
                                  </button>
                                </>
                              )}
                              {p.proposal.sourceUrl && (
                                <a className="btn tonal small" href={p.proposal.sourceUrl} target="_blank" rel="noreferrer">
                                  {t('researchOpenSource')} ↗
                                </a>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                }

                const p = group.primary;
                return (
                  <div key={group.key} className="sysadmin-log-row">
                    <div className="sysadmin-log-head">
                      <span className="role-chip">{group.mergedScore}%</span>
                      {group.agreement === 'agreed' && (
                        <span className="sev-pill sev-agreed">
                          {t('researchAgreedBadge', { n: String(group.providers.length) })}
                        </span>
                      )}
                      <b>{p.proposal.summary || 'Proposal'}</b>
                      {p.status === 'submitted' && <span className="sev-pill">{t('researchSubmittedBadge')}</span>}
                    </div>
                    {p.proposal.sourceQuote && <p className="muted small" style={{ margin: 0 }}>“{p.proposal.sourceQuote}”</p>}
                    <div className="ai-key-actions">
                      {p.status === 'draft' && (
                        <>
                          <button type="button" className="btn primary small" disabled={busy} onClick={() => handleSubmitProposal(p.id)}>
                            {t('researchSubmitSuggestion')}
                          </button>
                          <button type="button" className="btn ghost small" disabled={busy} onClick={() => handleDismissProposal(p.id)}>
                            {t('researchDismiss')}
                          </button>
                        </>
                      )}
                      {p.proposal.sourceUrl && (
                        <a className="btn tonal small" href={p.proposal.sourceUrl} target="_blank" rel="noreferrer">
                          {t('researchOpenSource')} ↗
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
