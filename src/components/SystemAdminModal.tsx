import { useCallback, useEffect, useState } from 'react';
import { cloudStore } from '../data/cloudStore';
import type { AuditLogEntry, SystemAdminOverview } from '../lib/supabase';
import { useLang } from '../lib/LangContext';
import { Icon } from './Icons';

interface Props {
  onClose: () => void;
}

export function SystemAdminModal({ onClose }: Props) {
  const { lang, t } = useLang();
  const [tab, setTab] = useState<'overview' | 'logs'>('overview');
  const [overview, setOverview] = useState<SystemAdminOverview | null>(null);
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [severity, setSeverity] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(true);
  const [err, setErr] = useState('');

  const loadAll = useCallback(async () => {
    setBusy(true);
    setErr('');
    try {
      const [ov, lg] = await Promise.all([
        cloudStore.getSystemAdminOverview(),
        cloudStore.listSystemAdminLogs({ severity: severity || undefined, search: search || undefined, limit: 150 }),
      ]);
      setOverview(ov);
      setLogs(lg);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [severity, search]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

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
      </div>
    </div>
  );
}
