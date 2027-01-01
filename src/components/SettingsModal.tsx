import { useEffect, useState } from 'react';
import { AI_PROVIDERS, formatUsd, validateApiKeyFormat, type AiProvider } from '../lib/aiKeys';
import { supportMailto } from '../lib/config';
import { usePwaInstall } from '../lib/pwa';
import { LANGS, type Lang, type MsgKey } from '../lib/i18n';
import { normalizeNotificationPrefs, type NotificationPrefs } from '../lib/settings';
import { formatPrivacyAction, isDeleteConfirmed } from '../lib/privacy';
import type { PrivacyAccessLog, Profile, TreeMembership, UserApiKey } from '../lib/supabase';
import { cloudStore } from '../data/cloudStore';
import { useLang } from '../lib/LangContext';
import { Icon } from './Icons';
import { AiCallsLogPanel } from './AiCallsLogPanel';

export type SettingsTab = 'profile' | 'language' | 'aiKeys' | 'aiCalls' | 'notifications' | 'privacy';

interface Props {
  initialTab?: SettingsTab;
  isCloud?: boolean;
  activeAiCallsCount?: number;
  profile: Profile;
  trees: TreeMembership[];
  activeTreeId?: string;
  onProfileUpdated: () => Promise<void>;
  onLang: (l: Lang) => void;
  autoTranslate?: { on: boolean; set: (v: boolean) => void };
  onOpenBackup?: () => void;
  onActiveAiCallsChange?: (count: number) => void;
  onOpenResearch?: () => void;
  onOpenUpload?: () => void;
  onTreeDeleted?: () => Promise<void>;
  onAccountDeleted?: () => void;
  onClose: () => void;
}

const TABS: { id: SettingsTab; label: MsgKey }[] = [
  { id: 'profile', label: 'settingsTabProfile' },
  { id: 'language', label: 'settingsTabLanguage' },
  { id: 'aiKeys', label: 'settingsTabAiKeys' },
  { id: 'aiCalls', label: 'settingsTabAiCalls' },
  { id: 'notifications', label: 'settingsTabNotifications' },
  { id: 'privacy', label: 'settingsTabPrivacy' },
];

export function SettingsModal({
  initialTab = 'profile',
  isCloud = true,
  activeAiCallsCount = 0,
  profile,
  trees,
  activeTreeId,
  onProfileUpdated,
  onLang,
  autoTranslate,
  onOpenBackup,
  onActiveAiCallsChange,
  onOpenResearch,
  onOpenUpload,
  onTreeDeleted,
  onAccountDeleted,
  onClose,
}: Props) {
  const { lang, t } = useLang();
  const pwa = usePwaInstall();
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [callsProviderFilter, setCallsProviderFilter] = useState<AiProvider | 'all'>('all');
  const [liveCount, setLiveCount] = useState(activeAiCallsCount);

  useEffect(() => {
    setLiveCount(activeAiCallsCount);
  }, [activeAiCallsCount]);

  // Profile tab state
  const [displayName, setDisplayName] = useState(profile.display_name ?? '');
  const [avatarUrl, setAvatarUrl] = useState(profile.avatar_url ?? '');
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileMsg, setProfileMsg] = useState('');

  // Notifications tab state
  const [notif, setNotif] = useState<NotificationPrefs>(() => normalizeNotificationPrefs(profile.notification_prefs));
  const [notifBusy, setNotifBusy] = useState(false);
  const [notifMsg, setNotifMsg] = useState('');

  // AI Research Keys tab state
  const [keys, setKeys] = useState<UserApiKey[]>([]);
  const [loadingKeys, setLoadingKeys] = useState(true);
  const [drafts, setDrafts] = useState<Partial<Record<AiProvider, string>>>({});
  const [replacing, setReplacing] = useState<Partial<Record<AiProvider, boolean>>>({});
  const [busyKey, setBusyKey] = useState<AiProvider | null>(null);
  const [feedback, setFeedback] = useState<Partial<Record<AiProvider, { ok: boolean; text: string }>>>({});

  // Privacy & data tab state (Issue #31)
  const activeTree = trees.find((tr) => tr.tree_id === activeTreeId);
  const isActiveTreeOwner = activeTree?.role === 'owner';
  const [privacyLogs, setPrivacyLogs] = useState<PrivacyAccessLog[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [privacyBusy, setPrivacyBusy] = useState(false);
  const [privacyError, setPrivacyError] = useState('');

  useEffect(() => {
    if (tab !== 'privacy' || !activeTreeId || !isActiveTreeOwner) return;
    let cancelled = false;
    setLoadingLogs(true);
    cloudStore
      .listPrivacyAccessLogs(activeTreeId, 30)
      .then((rows) => {
        if (!cancelled) setPrivacyLogs(rows);
      })
      .catch(() => {
        if (!cancelled) setPrivacyLogs([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingLogs(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tab, activeTreeId, isActiveTreeOwner]);

  const handleDeleteTree = async () => {
    if (!activeTreeId || !isActiveTreeOwner) return;
    const typed = window.prompt(t('privacyDeleteTreeConfirm'));
    if (typed === null || !isDeleteConfirmed(typed)) return;
    setPrivacyBusy(true);
    setPrivacyError('');
    try {
      await cloudStore.deleteMyTree(activeTreeId);
      onClose();
      if (onTreeDeleted) await onTreeDeleted();
    } catch (e) {
      setPrivacyError(e instanceof Error ? e.message : String(e));
    } finally {
      setPrivacyBusy(false);
    }
  };

  const handleDeleteAccount = async () => {
    const typed = window.prompt(t('privacyDeleteAccountConfirm'));
    if (typed === null || !isDeleteConfirmed(typed)) return;
    setPrivacyBusy(true);
    setPrivacyError('');
    try {
      await cloudStore.deleteMyAccount();
      onClose();
      onAccountDeleted?.();
    } catch (e) {
      setPrivacyError(e instanceof Error ? e.message : String(e));
    } finally {
      setPrivacyBusy(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    if (isCloud) {
      cloudStore.listUserApiKeys().then((rows) => {
        if (!cancelled) {
          setKeys(rows);
          setLoadingKeys(false);
        }
      });
    } else {
      setLoadingKeys(false);
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose, isCloud]);

  const byProvider = new Map<AiProvider, UserApiKey>(keys.map((k) => [k.provider, k]));
  const connected = AI_PROVIDERS.filter((p) => byProvider.has(p.id));

  const formatDate = (iso: string) => {
    try {
      return new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(new Date(iso));
    } catch {
      return iso.slice(0, 10);
    }
  };

  const saveProfile = async () => {
    setProfileBusy(true);
    setProfileMsg('');
    try {
      await cloudStore.updateMyProfile({
        displayName: displayName.trim(),
        avatarUrl: avatarUrl.trim(),
      });
      await onProfileUpdated();
      setProfileMsg(t('profileSaved'));
    } catch (e) {
      setProfileMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setProfileBusy(false);
    }
  };

  const handleLangChange = async (next: Lang) => {
    onLang(next);
    try {
      await cloudStore.updateMyProfile({ preferredLang: next });
      await onProfileUpdated();
    } catch {
      // Local language still applies immediately even if offline
    }
  };

  const toggleNotif = async (key: keyof NotificationPrefs, value: boolean) => {
    const next = { ...notif, [key]: value };
    setNotif(next);
    setNotifBusy(true);
    setNotifMsg('');
    try {
      await cloudStore.updateMyProfile({ notificationPrefs: next });
      await onProfileUpdated();
      setNotifMsg(t('notifSaved'));
    } catch (e) {
      setNotifMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setNotifBusy(false);
    }
  };

  const handleSaveKey = async (provider: AiProvider) => {
    const raw = (drafts[provider] ?? '').trim();
    const check = validateApiKeyFormat(provider, raw);
    if (!check.ok) {
      setFeedback((cur) => ({ ...cur, [provider]: { ok: false, text: check.error ?? t('aiKeyInvalid') } }));
      return;
    }
    setBusyKey(provider);
    setFeedback((cur) => ({ ...cur, [provider]: undefined }));
    try {
      const existing = byProvider.get(provider);
      const saved = await cloudStore.saveUserApiKey(provider, raw, existing?.use_by_default ?? true);
      setKeys((cur) => [...cur.filter((k) => k.provider !== provider), saved]);
      setDrafts((cur) => ({ ...cur, [provider]: '' }));
      setReplacing((cur) => ({ ...cur, [provider]: false }));
      setFeedback((cur) => ({ ...cur, [provider]: { ok: true, text: t('aiKeySaved') } }));
    } catch (e) {
      setFeedback((cur) => ({ ...cur, [provider]: { ok: false, text: e instanceof Error ? e.message : String(e) } }));
    } finally {
      setBusyKey(null);
    }
  };

  const handleTestKey = async (provider: AiProvider) => {
    setBusyKey(provider);
    setFeedback((cur) => ({ ...cur, [provider]: undefined }));
    try {
      const res = await cloudStore.validateUserApiKey(provider);
      if (res.valid) {
        setKeys((cur) =>
          cur.map((k) => (k.provider === provider ? { ...k, last_validated_at: res.last_validated_at ?? k.last_validated_at } : k)),
        );
        setFeedback((cur) => ({ ...cur, [provider]: { ok: true, text: t('aiKeyTestOk') } }));
      } else {
        setFeedback((cur) => ({ ...cur, [provider]: { ok: false, text: res.reason || t('aiKeyInvalid') } }));
      }
    } catch (e) {
      setFeedback((cur) => ({ ...cur, [provider]: { ok: false, text: e instanceof Error ? e.message : String(e) } }));
    } finally {
      setBusyKey(null);
    }
  };

  const handleRemoveKey = async (provider: AiProvider) => {
    setBusyKey(provider);
    setFeedback((cur) => ({ ...cur, [provider]: undefined }));
    try {
      await cloudStore.deleteUserApiKey(provider);
      setKeys((cur) => cur.filter((k) => k.provider !== provider));
      setReplacing((cur) => ({ ...cur, [provider]: false }));
    } catch (e) {
      setFeedback((cur) => ({ ...cur, [provider]: { ok: false, text: e instanceof Error ? e.message : String(e) } }));
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleDefaultKey = async (provider: AiProvider, checked: boolean) => {
    setBusyKey(provider);
    try {
      const updated = await cloudStore.setUserApiKeyDefault(provider, checked);
      setKeys((cur) => cur.map((k) => (k.provider === provider ? updated : k)));
    } catch (e) {
      setFeedback((cur) => ({ ...cur, [provider]: { ok: false, text: e instanceof Error ? e.message : String(e) } }));
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className={`modal settings-modal${tab === 'aiCalls' ? ' settings-modal--wide' : ''}`}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={t('settingsTitle')}
      >
        <div className="settings-head">
          <h2>{t('settingsTitle')}</h2>
          <button type="button" className="icon-btn big" onClick={onClose} aria-label={t('close')}>
            <Icon name="close" />
          </button>
        </div>

        <nav className="settings-tabs" role="tablist">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={`settings-tab${tab === item.id ? ' on' : ''}`}
              onClick={() => setTab(item.id)}
            >
              <span>{t(item.label)}</span>
              {item.id === 'aiCalls' && liveCount > 0 && (
                <span className="ai-tab-live-badge">
                  <span className="ai-live-dot sm" />
                  <span>{t('aiCallsLiveBadge', { n: String(liveCount) })}</span>
                </span>
              )}
            </button>
          ))}
        </nav>

        {tab === 'profile' && (
          <div className="settings-section">
            <label className="field">
              <span>{t('profileDisplayName')}</span>
              <input value={displayName} disabled={profileBusy} onChange={(e) => setDisplayName(e.target.value)} />
            </label>
            <label className="field">
              <span>{t('profileAvatarUrl')}</span>
              <input dir="ltr" value={avatarUrl} disabled={profileBusy} onChange={(e) => setAvatarUrl(e.target.value)} placeholder="https://..." />
            </label>
            <div>
              <button type="button" className="btn primary small" disabled={profileBusy} onClick={saveProfile}>
                {t('save')}
              </button>
            </div>
            {profileMsg && <p className="ai-key-ok">{profileMsg}</p>}

            {trees.length > 0 && (
              <div className="profile-trees">
                <h3 style={{ margin: '8px 0 0', fontSize: 15 }}>{t('profileTreesTitle')}</h3>
                {trees.map((tr) => (
                  <div key={tr.tree_id} className="profile-tree-row">
                    <b>{tr.name}</b>
                    <span className="role-chip">{t(`treeRole_${tr.role}` as MsgKey)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'language' && (
          <div className="settings-section">
            <p className="muted small" style={{ margin: 0 }}>{t('langSyncHint')}</p>
            <div className="segmented wrap">
              {LANGS.map((l) => (
                <button
                  key={l.code}
                  type="button"
                  className={`seg${l.code === lang ? ' on' : ''}`}
                  onClick={() => handleLangChange(l.code)}
                >
                  {l.label}
                </button>
              ))}
            </div>
            {autoTranslate && (
              <label className="settings-toggle">
                <span>
                  <b>{t('autoTranslate')}</b>
                  <br />
                  <small className="muted">{t('autoTranslateHint')}</small>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  className="switch"
                  checked={autoTranslate.on}
                  onChange={(e) => autoTranslate.set(e.target.checked)}
                />
              </label>
            )}
          </div>
        )}

        {tab === 'aiKeys' && (
          <div className="settings-section">
            <p className="muted small" style={{ margin: 0 }}>{t('aiKeysSubtitle')}</p>
            <div className="ai-keys-notice">{t('aiKeysVaultNotice')}</div>

            {loadingKeys ? (
              <p className="muted">…</p>
            ) : (
              <div className="ai-keys-list">
                {AI_PROVIDERS.map((p) => {
                  const saved = byProvider.get(p.id);
                  const showInput = !saved || replacing[p.id];
                  const isBusy = busyKey === p.id;
                  const fb = feedback[p.id];

                  return (
                    <section key={p.id} className="ai-key-card">
                      <div className="ai-key-card-head">
                        <div>
                          <b>{p.name}</b>
                          {saved && <span className="role-chip">{t('aiKeyConnected')}</span>}
                        </div>
                        <a className="link-btn small" href={p.consoleUrl} target="_blank" rel="noreferrer">
                          {t('aiKeyOpenConsole', { console: p.consoleName })} ↗
                        </a>
                      </div>

                      {saved && !showInput ? (
                        <>
                          <div className="ai-key-meta">
                            <code className="invite-link-url" dir="ltr">{saved.key_hint ?? '…'}</code>
                            <span className="muted small">{t('aiKeyAdded', { date: formatDate(saved.created_at) })}</span>
                            <span className="muted small">{t('aiKeyRuns', { n: String(saved.run_count) })}</span>
                            <span className="muted small">{t('aiKeySpend', { amount: formatUsd(saved.estimated_spend_usd) })}</span>
                          </div>
                          <div className="ai-key-actions">
                            <button type="button" className="btn tonal small" disabled={isBusy} onClick={() => handleTestKey(p.id)}>
                              {t('aiKeyTest')}
                            </button>
                            <button
                              type="button"
                              className="btn ghost small"
                              onClick={() => {
                                setCallsProviderFilter(p.id);
                                setTab('aiCalls');
                              }}
                            >
                              {t('aiCallsViewLogLink')}
                            </button>
                            <button
                              type="button"
                              className="btn ghost small"
                              disabled={isBusy}
                              onClick={() => setReplacing((cur) => ({ ...cur, [p.id]: true }))}
                            >
                              {t('aiKeyReplace')}
                            </button>
                            <button type="button" className="btn ghost small" disabled={isBusy} onClick={() => handleRemoveKey(p.id)}>
                              {t('remove')}
                            </button>
                          </div>
                        </>
                      ) : (
                        <div className="ai-key-form">
                          <input
                            type="password"
                            dir="ltr"
                            autoComplete="off"
                            placeholder={p.placeholder}
                            value={drafts[p.id] ?? ''}
                            disabled={isBusy}
                            onChange={(e) => setDrafts((cur) => ({ ...cur, [p.id]: e.target.value }))}
                          />
                          <button
                            type="button"
                            className="btn primary small"
                            disabled={isBusy || !(drafts[p.id] ?? '').trim()}
                            onClick={() => handleSaveKey(p.id)}
                          >
                            {saved ? t('aiKeyReplace') : t('aiKeyConnect')}
                          </button>
                          {saved && (
                            <button
                              type="button"
                              className="btn ghost small"
                              disabled={isBusy}
                              onClick={() => setReplacing((cur) => ({ ...cur, [p.id]: false }))}
                            >
                              {t('cancel')}
                            </button>
                          )}
                        </div>
                      )}

                      {fb && <p className={fb.ok ? 'ai-key-ok' : 'error'}>{fb.text}</p>}
                    </section>
                  );
                })}

                {connected.length > 0 && (
                  <section className="ai-key-defaults">
                    <h3>{t('aiKeyDefaultsTitle')}</h3>
                    <p className="muted small">{t('aiKeyDefaultsHint')}</p>
                    <div className="ai-key-default-checks">
                      {connected.map((p) => {
                        const saved = byProvider.get(p.id)!;
                        return (
                          <label key={p.id} className="ai-key-check">
                            <input
                              type="checkbox"
                              checked={saved.use_by_default}
                              disabled={busyKey === p.id}
                              onChange={(e) => handleToggleDefaultKey(p.id, e.target.checked)}
                            />
                            <span>{p.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  </section>
                )}
              </div>
            )}
          </div>
        )}

        {tab === 'aiCalls' && (
          <div className="settings-section">
            <AiCallsLogPanel
              userId={profile.user_id}
              isCloud={isCloud}
              initialProviderFilter={callsProviderFilter}
              onActiveCountChange={(n) => {
                setLiveCount(n);
                onActiveAiCallsChange?.(n);
              }}
              onOpenAiKeys={() => setTab('aiKeys')}
              onOpenResearch={
                onOpenResearch
                  ? () => {
                      onClose();
                      onOpenResearch();
                    }
                  : undefined
              }
              onOpenUpload={
                onOpenUpload
                  ? () => {
                      onClose();
                      onOpenUpload();
                    }
                  : undefined
              }
            />
          </div>
        )}

        {tab === 'notifications' && (
          <div className="settings-section">
            <h3 style={{ margin: 0, fontSize: 15 }}>{t('notifTitle')}</h3>
            <label className="settings-toggle">
              <span>{t('notifResearch')}</span>
              <input
                type="checkbox"
                role="switch"
                className="switch"
                checked={notif.research_completed}
                disabled={notifBusy}
                onChange={(e) => toggleNotif('research_completed', e.target.checked)}
              />
            </label>
            <label className="settings-toggle">
              <span>{t('notifConnections')}</span>
              <input
                type="checkbox"
                role="switch"
                className="switch"
                checked={notif.connection_match}
                disabled={notifBusy}
                onChange={(e) => toggleNotif('connection_match', e.target.checked)}
              />
            </label>
            <label className="settings-toggle">
              <span>{t('notifBackups')}</span>
              <input
                type="checkbox"
                role="switch"
                className="switch"
                checked={notif.backup_reminders}
                disabled={notifBusy}
                onChange={(e) => toggleNotif('backup_reminders', e.target.checked)}
              />
            </label>
            {notifMsg && <p className="ai-key-ok">{notifMsg}</p>}
          </div>
        )}

        {tab === 'privacy' && (
          <div className="settings-section">
            <div className="backup-disclaimer">{t('backupDisclaimer')}</div>
            <div className="ai-key-actions">
              {onOpenBackup && (
                <button
                  type="button"
                  className="btn primary small"
                  onClick={() => {
                    if (activeTreeId) void cloudStore.recordPrivacyAccess('tree_export', { source: 'settings' }, activeTreeId);
                    onClose();
                    onOpenBackup();
                  }}
                >
                  {t('privacyOpenBackup')}
                </button>
              )}
              <a className="btn tonal small" href={`${import.meta.env.BASE_URL}privacy.html`} target="_blank" rel="noreferrer">
                {t('privacyReadPolicy')} ↗
              </a>
              <a className="btn tonal small" href={`${import.meta.env.BASE_URL}terms.html`} target="_blank" rel="noreferrer">
                {t('privacyReadTerms')} ↗
              </a>
              <a className="btn tonal small" href={supportMailto('My Family Tree — Support')}>
                {t('supportEmailLabel')}
              </a>
            </div>

            <section className="pwa-install-card">
              <div>
                <b>{t('pwaInstallTitle')}</b>
                <div className="muted small">
                  {pwa.isIos ? t('pwaIosHint') : t('pwaInstallHint')}
                </div>
              </div>
              {pwa.isInstalled ? (
                <span className="role-chip">{t('pwaInstalledBadge')}</span>
              ) : pwa.canInstall ? (
                <button type="button" className="btn primary small" onClick={() => void pwa.promptInstall()}>
                  {t('pwaInstallBtn')}
                </button>
              ) : null}
            </section>

            {isActiveTreeOwner && activeTreeId && (
              <section className="privacy-log-box">
                <h3 style={{ margin: 0, fontSize: 14 }}>{t('privacyAccessLogTitle')}</h3>
                <p className="muted small" style={{ margin: '4px 0 0' }}>{t('privacyAccessLogHint')}</p>
                {loadingLogs ? (
                  <p className="muted small">…</p>
                ) : privacyLogs.length === 0 ? (
                  <p className="muted small" style={{ margin: '8px 0 0' }}>{t('privacyAccessLogEmpty')}</p>
                ) : (
                  <ul className="privacy-log-list">
                    {privacyLogs.map((entry) => (
                      <li key={entry.id} className="privacy-log-item">
                        <span>
                          <b>{formatPrivacyAction(entry.action)}</b> · <span className="muted">{entry.actor_label}</span>
                        </span>
                        <span className="muted">{formatDate(entry.created_at)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            <section className="danger-zone">
              <h3>{t('privacyDangerTitle')}</h3>
              {isActiveTreeOwner && activeTreeId && (
                <div className="danger-row">
                  <div>
                    <b>{t('privacyDeleteTreeTitle')}</b>
                    <div className="muted small">{t('privacyDeleteTreeHint')}</div>
                  </div>
                  <button type="button" className="btn danger small" disabled={privacyBusy} onClick={handleDeleteTree}>
                    {t('privacyDeleteTreeBtn')}
                  </button>
                </div>
              )}
              <div className="danger-row">
                <div>
                  <b>{t('privacyDeleteAccountTitle')}</b>
                  <div className="muted small">{t('privacyDeleteAccountHint')}</div>
                </div>
                <button type="button" className="btn danger small" disabled={privacyBusy} onClick={handleDeleteAccount}>
                  {t('privacyDeleteAccountBtn')}
                </button>
              </div>
              {privacyError && <p className="error" style={{ margin: 0 }}>{privacyError}</p>}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
