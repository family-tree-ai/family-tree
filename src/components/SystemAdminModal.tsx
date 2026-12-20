import { useCallback, useEffect, useState } from 'react';
import { cloudStore } from '../data/cloudStore';
import type { AiPromptTemplate, AuditLogEntry, ResearchJobEntry, SystemAdminOverview } from '../lib/supabase';
import {
  PROMPT_PROVIDERS,
  PROMPT_STAGES,
  renderPromptPreview,
  validatePromptTemplate,
  type PromptProvider,
  type PromptStage,
} from '../lib/prompts';
import { useLang } from '../lib/LangContext';
import { Icon } from './Icons';

interface Props {
  onClose: () => void;
}

export function SystemAdminModal({ onClose }: Props) {
  const { lang, t } = useLang();
  const [tab, setTab] = useState<'overview' | 'logs' | 'prompts' | 'moderation'>('overview');
  const [overview, setOverview] = useState<SystemAdminOverview | null>(null);
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [prompts, setPrompts] = useState<AiPromptTemplate[]>([]);
  const [jobs, setJobs] = useState<ResearchJobEntry[]>([]);
  const [severity, setSeverity] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(true);
  const [err, setErr] = useState('');

  // Moderation & takedown state
  const [modAction, setModAction] = useState<
    'suspend_tree' | 'unsuspend_tree' | 'suspend_user' | 'unsuspend_user' | 'revoke_invite' | 'set_quota' | 'takedown_tree' | 'purge_user_keys'
  >('suspend_tree');
  const [modTarget, setModTarget] = useState('');
  const [modQuotaMb, setModQuotaMb] = useState('250');
  const [modReason, setModReason] = useState('');
  const [modBusy, setModBusy] = useState(false);
  const [modMsg, setModMsg] = useState('');

  // AI Prompts editor state
  const [stage, setStage] = useState<PromptStage>('planner');
  const [provider, setProvider] = useState<PromptProvider>('default');
  const [draftBody, setDraftBody] = useState('');
  const [changelog, setChangelog] = useState('');
  const [showPreview, setShowPreview] = useState(false);
  const [promptBusy, setPromptBusy] = useState(false);
  const [promptMsg, setPromptMsg] = useState('');

  const loadAll = useCallback(async () => {
    setBusy(true);
    setErr('');
    try {
      const [ov, lg, pr, jb] = await Promise.all([
        cloudStore.getSystemAdminOverview(),
        cloudStore.listSystemAdminLogs({ severity: severity || undefined, search: search || undefined, limit: 150 }),
        cloudStore.listAiPromptTemplates(),
        cloudStore.listSystemAdminJobs(),
      ]);
      setOverview(ov);
      setLogs(lg);
      setPrompts(pr);
      setJobs(jb);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [severity, search]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Sync editor draft whenever stage/provider/prompts change
  useEffect(() => {
    const matching = prompts.filter((p) => p.stage === stage && p.provider === provider);
    const active = matching.find((p) => p.is_active) ?? matching[0];
    if (active) {
      setDraftBody(active.body);
    } else {
      const fallback = prompts.find((p) => p.stage === stage && p.provider === 'default' && p.is_active);
      setDraftBody(fallback?.body ?? '');
    }
  }, [stage, provider, prompts]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const formatTime = (iso: string) => {
    try {
      return new Intl.DateTimeFormat(lang, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));
    } catch {
      return iso.slice(0, 16);
    }
  };

  const validation = validatePromptTemplate(stage, draftBody);
  const versionHistory = prompts.filter((p) => p.stage === stage && p.provider === provider);

  const handleSavePrompt = async () => {
    if (!validation.ok) return;
    setPromptBusy(true);
    setPromptMsg('');
    setErr('');
    try {
      await cloudStore.saveAiPromptTemplate({
        stage,
        provider,
        body: draftBody,
        changelog: changelog.trim() || undefined,
        activate: true,
      });
      setChangelog('');
      await loadAll();
      setPromptMsg(t('sysAdminPromptSaved'));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setPromptBusy(false);
    }
  };

  const handleActivatePrompt = async (id: string) => {
    setPromptBusy(true);
    setPromptMsg('');
    setErr('');
    try {
      await cloudStore.activateAiPromptTemplate(id);
      await loadAll();
      setPromptMsg(t('sysAdminPromptActivated'));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setPromptBusy(false);
    }
  };

  const handleJobAction = async (runId: string, action: 'cancel' | 'requeue') => {
    const reason = window.prompt(t('sysAdminModReason'));
    if (!reason || reason.trim().length < 3) return;
    setModBusy(true);
    setModMsg('');
    setErr('');
    try {
      await cloudStore.cancelOrRequeueJob(runId, action, reason.trim());
      await loadAll();
      setModMsg(t('sysAdminModDone'));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setModBusy(false);
    }
  };

  const handleModerationSubmit = async () => {
    const target = modTarget.trim();
    const reason = modReason.trim();
    if (!target || reason.length < 3) return;
    if (!window.confirm(`Confirm ${modAction} on "${target}"?\nReason: ${reason}`)) return;
    setModBusy(true);
    setModMsg('');
    setErr('');
    try {
      if (modAction === 'suspend_tree') await cloudStore.setTreeSuspension(target, true, reason);
      else if (modAction === 'unsuspend_tree') await cloudStore.setTreeSuspension(target, false, reason);
      else if (modAction === 'suspend_user') await cloudStore.setUserSuspension(target, true, reason);
      else if (modAction === 'unsuspend_user') await cloudStore.setUserSuspension(target, false, reason);
      else if (modAction === 'revoke_invite') await cloudStore.systemAdminRevokeInvite(target, reason);
      else if (modAction === 'set_quota') await cloudStore.setTreeQuota(target, Number(modQuotaMb) || null, reason);
      else if (modAction === 'takedown_tree') await cloudStore.takedownTree(target, reason);
      else if (modAction === 'purge_user_keys') await cloudStore.gdprPurgeUserKeys(target, reason);
      setModTarget('');
      setModReason('');
      await loadAll();
      setModMsg(t('sysAdminModDone'));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setModBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal sysadmin-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={t('sysAdminTitle')}>
        <div className="settings-head">
          <div>
            <h2>{t('sysAdminTitle')}</h2>
            <p className="muted small" style={{ margin: 0 }}>{t('sysAdminSubtitle')}</p>
          </div>
          <button type="button" className="icon-btn big" onClick={onClose} aria-label={t('close')}>
            <Icon name="close" />
          </button>
        </div>

        <div className="sysadmin-bar">
          <div className="segmented">
            <button type="button" className={`seg${tab === 'overview' ? ' on' : ''}`} onClick={() => setTab('overview')}>
              {t('sysAdminOverview')}
            </button>
            <button type="button" className={`seg${tab === 'logs' ? ' on' : ''}`} onClick={() => setTab('logs')}>
              {t('sysAdminLogs')}
            </button>
            <button type="button" className={`seg${tab === 'prompts' ? ' on' : ''}`} onClick={() => setTab('prompts')}>
              {t('sysAdminPrompts')}
            </button>
            <button type="button" className={`seg${tab === 'moderation' ? ' on' : ''}`} onClick={() => setTab('moderation')}>
              {t('sysAdminModeration')}
            </button>
          </div>
          <button type="button" className="btn tonal small" disabled={busy} onClick={loadAll}>
            {t('sysAdminRefresh')}
          </button>
        </div>

        {err && <p className="error">{err}</p>}

        {tab === 'overview' && overview && (
          <div className="sysadmin-grid">
            <div className="sysadmin-metric">
              <span className="muted small">{t('sysAdminTrees')}</span>
              <b>{overview.trees_total}</b>
              <small className="muted">{overview.trees_public} public · {overview.trees_private} private</small>
            </div>
            <div className="sysadmin-metric">
              <span className="muted small">{t('sysAdminUsers')}</span>
              <b>{overview.users_total}</b>
              <small className="muted">+{overview.users_last_7d} (7d) · +{overview.users_last_30d} (30d)</small>
            </div>
            <div className="sysadmin-metric">
              <span className="muted small">{t('sysAdminResearch')}</span>
              <b>{overview.research_runs_running + overview.research_runs_queued}</b>
              <small className="muted">
                {overview.research_runs_completed} done · {overview.research_runs_failed} failed · {overview.research_runs_cancelled} cancelled
              </small>
            </div>
            <div className="sysadmin-metric">
              <span className="muted small">{t('sysAdminConnections')}</span>
              <b>{overview.connections_linked}</b>
              <small className="muted">{overview.connections_suggested} suggested · {overview.connections_rejected} rejected</small>
            </div>
            <div className="sysadmin-metric">
              <span className="muted small">{t('sysAdminEvents24h')}</span>
              <b>{overview.audit_logs_24h}</b>
              <small className="muted">{overview.errors_24h} errors (24h)</small>
            </div>
          </div>
        )}

        {tab === 'logs' && (
          <div className="settings-section">
            <div className="sysadmin-filters">
              <input
                type="search"
                placeholder={t('sysAdminSearchLogs')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <select value={severity} onChange={(e) => setSeverity(e.target.value)} aria-label="Severity">
                <option value="">All severities</option>
                <option value="info">info</option>
                <option value="warn">warn</option>
                <option value="error">error</option>
              </select>
            </div>

            <div className="sysadmin-log-list">
              {logs.length === 0 ? (
                <p className="muted small">{t('sysAdminNoLogs')}</p>
              ) : (
                logs.map((entry) => (
                  <div key={entry.id} className={`sysadmin-log-row sev-${entry.severity}`}>
                    <div className="sysadmin-log-head">
                      <span className={`sev-pill sev-${entry.severity}`}>{entry.severity}</span>
                      <code dir="ltr">{entry.event_type}</code>
                      <span className="muted small" dir="ltr">{formatTime(entry.created_at)}</span>
                    </div>
                    <div className="muted small" dir="ltr">
                      {entry.tree_id && <span>tree:{entry.tree_id.slice(0, 8)} </span>}
                      {entry.target_id && <span>target:{entry.target_id.slice(0, 12)} </span>}
                      {Object.keys(entry.metadata ?? {}).length > 0 && <span>{JSON.stringify(entry.metadata)}</span>}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {tab === 'prompts' && (
          <div className="settings-section">
            <div className="sysadmin-filters">
              <select value={stage} onChange={(e) => setStage(e.target.value as PromptStage)} aria-label="Stage">
                {PROMPT_STAGES.map((s) => (
                  <option key={s.id} value={s.id}>{s.label}</option>
                ))}
              </select>
              <select value={provider} onChange={(e) => setProvider(e.target.value as PromptProvider)} aria-label="Provider">
                {PROMPT_PROVIDERS.map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
              <button type="button" className="btn tonal small" onClick={() => setShowPreview((v) => !v)}>
                {showPreview ? t('sysAdminHidePreview') : t('sysAdminPreview')}
              </button>
            </div>

            <textarea
              className="prompt-editor"
              dir="ltr"
              rows={6}
              value={draftBody}
              disabled={promptBusy}
              onChange={(e) => setDraftBody(e.target.value)}
            />

            {!validation.ok && (
              <ul className="restore-warnings error">
                {validation.errors.map((e, i) => <li key={i}>{e}</li>)}
              </ul>
            )}

            {showPreview && (
              <div className="restore-preview" dir="ltr">
                <b>Synthetic preview:</b>
                <pre className="prompt-preview-pre">{renderPromptPreview(draftBody)}</pre>
              </div>
            )}

            <div className="ai-key-form">
              <input
                type="text"
                placeholder={t('sysAdminChangelog')}
                value={changelog}
                disabled={promptBusy}
                onChange={(e) => setChangelog(e.target.value)}
              />
              <button
                type="button"
                className="btn primary small"
                disabled={promptBusy || !validation.ok}
                onClick={handleSavePrompt}
              >
                {t('sysAdminSavePrompt')}
              </button>
            </div>

            {promptMsg && <p className="ai-key-ok">{promptMsg}</p>}

            {versionHistory.length > 0 && (
              <div className="sysadmin-log-list">
                {versionHistory.map((v) => (
                  <div key={v.id} className="sysadmin-log-row">
                    <div className="sysadmin-log-head">
                      <b>v{v.version}</b>
                      {v.is_active && <span className="role-chip">active</span>}
                      <span className="muted small" dir="ltr">{formatTime(v.created_at)}</span>
                      {!v.is_active && (
                        <button
                          type="button"
                          className="btn tonal small"
                          disabled={promptBusy}
                          onClick={() => handleActivatePrompt(v.id)}
                        >
                          {t('sysAdminRollback')}
                        </button>
                      )}
                    </div>
                    {v.changelog && <span className="muted small">{v.changelog}</span>}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'moderation' && (
          <div className="settings-section">
            <section className="backup-card">
              <h3>{t('sysAdminModActionsTitle')}</h3>
              <div className="sysadmin-filters">
                <select value={modAction} disabled={modBusy} onChange={(e) => setModAction(e.target.value as typeof modAction)}>
                  <option value="suspend_tree">Suspend Tree</option>
                  <option value="unsuspend_tree">Unsuspend Tree</option>
                  <option value="suspend_user">Suspend User</option>
                  <option value="unsuspend_user">Unsuspend User</option>
                  <option value="revoke_invite">Revoke Invite Code</option>
                  <option value="set_quota">Set Tree Storage Quota (MB)</option>
                  <option value="takedown_tree">GDPR Takedown Tree (DB + Storage)</option>
                  <option value="purge_user_keys">GDPR Purge User Vault API Keys</option>
                </select>
                {modAction === 'set_quota' && (
                  <input
                    type="number"
                    min={1}
                    dir="ltr"
                    style={{ maxWidth: 110 }}
                    value={modQuotaMb}
                    disabled={modBusy}
                    onChange={(e) => setModQuotaMb(e.target.value)}
                    placeholder="MB"
                  />
                )}
              </div>
              <div className="sysadmin-filters">
                <input
                  type="text"
                  dir="ltr"
                  placeholder={t('sysAdminModTarget')}
                  value={modTarget}
                  disabled={modBusy}
                  onChange={(e) => setModTarget(e.target.value)}
                />
                <input
                  type="text"
                  placeholder={t('sysAdminModReason')}
                  value={modReason}
                  disabled={modBusy}
                  onChange={(e) => setModReason(e.target.value)}
                />
              </div>
              <div>
                <button
                  type="button"
                  className="btn primary small"
                  disabled={modBusy || !modTarget.trim() || modReason.trim().length < 3}
                  onClick={handleModerationSubmit}
                >
                  {t('continue')}
                </button>
              </div>
              {modMsg && <p className="ai-key-ok">{modMsg}</p>}
            </section>

            <section className="backup-card">
              <h3>{t('sysAdminJobsTitle')}</h3>
              <div className="sysadmin-log-list">
                {jobs.length === 0 ? (
                  <p className="muted small" style={{ margin: 0 }}>{t('sysAdminNoJobs')}</p>
                ) : (
                  jobs.map((job) => (
                    <div key={job.id} className="sysadmin-log-row">
                      <div className="sysadmin-log-head">
                        <span className={`sev-pill${job.status === 'failed' ? ' sev-error' : job.status === 'cancelled' ? ' sev-warn' : ''}`}>
                          {job.status}
                        </span>
                        <code dir="ltr">{job.provider} · {job.id.slice(0, 8)}</code>
                        <span className="muted small" dir="ltr">{formatTime(job.created_at)}</span>
                        {(job.status === 'queued' || job.status === 'running') && (
                          <button type="button" className="btn ghost small" disabled={modBusy} onClick={() => handleJobAction(job.id, 'cancel')}>
                            {t('sysAdminForceCancel')}
                          </button>
                        )}
                        {(job.status === 'failed' || job.status === 'cancelled') && (
                          <button type="button" className="btn tonal small" disabled={modBusy} onClick={() => handleJobAction(job.id, 'requeue')}>
                            {t('sysAdminRequeue')}
                          </button>
                        )}
                      </div>
                      {job.error_message && <span className="muted small" dir="ltr">{job.error_message}</span>}
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
