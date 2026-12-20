import { useEffect, useState } from 'react';
import { AI_PROVIDERS, formatUsd, validateApiKeyFormat, type AiProvider } from '../lib/aiKeys';
import type { UserApiKey } from '../lib/supabase';
import { cloudStore } from '../data/cloudStore';
import { useLang } from '../lib/LangContext';
import { Icon } from './Icons';

interface Props {
  onClose: () => void;
}

export function SettingsModal({ onClose }: Props) {
  const { lang, t } = useLang();
  const [keys, setKeys] = useState<UserApiKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [drafts, setDrafts] = useState<Partial<Record<AiProvider, string>>>({});
  const [replacing, setReplacing] = useState<Partial<Record<AiProvider, boolean>>>({});
  const [busy, setBusy] = useState<AiProvider | null>(null);
  const [feedback, setFeedback] = useState<Partial<Record<AiProvider, { ok: boolean; text: string }>>>({});

  useEffect(() => {
    let cancelled = false;
    cloudStore.listUserApiKeys().then((rows) => {
      if (!cancelled) {
        setKeys(rows);
        setLoading(false);
      }
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const byProvider = new Map<AiProvider, UserApiKey>(keys.map((k) => [k.provider, k]));
  const connected = AI_PROVIDERS.filter((p) => byProvider.has(p.id));

  const formatDate = (iso: string) => {
    try {
      return new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(new Date(iso));
    } catch {
      return iso.slice(0, 10);
    }
  };

  const handleSave = async (provider: AiProvider) => {
    const raw = (drafts[provider] ?? '').trim();
    const check = validateApiKeyFormat(provider, raw);
    if (!check.ok) {
      setFeedback((cur) => ({ ...cur, [provider]: { ok: false, text: check.error ?? t('aiKeyInvalid') } }));
      return;
    }
    setBusy(provider);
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
      setBusy(null);
    }
  };

  const handleTest = async (provider: AiProvider) => {
    setBusy(provider);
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
      setBusy(null);
    }
  };

  const handleRemove = async (provider: AiProvider) => {
    setBusy(provider);
    setFeedback((cur) => ({ ...cur, [provider]: undefined }));
    try {
      await cloudStore.deleteUserApiKey(provider);
      setKeys((cur) => cur.filter((k) => k.provider !== provider));
      setReplacing((cur) => ({ ...cur, [provider]: false }));
    } catch (e) {
      setFeedback((cur) => ({ ...cur, [provider]: { ok: false, text: e instanceof Error ? e.message : String(e) } }));
    } finally {
      setBusy(null);
    }
  };

  const handleToggleDefault = async (provider: AiProvider, checked: boolean) => {
    setBusy(provider);
    try {
      const updated = await cloudStore.setUserApiKeyDefault(provider, checked);
      setKeys((cur) => cur.map((k) => (k.provider === provider ? updated : k)));
    } catch (e) {
      setFeedback((cur) => ({ ...cur, [provider]: { ok: false, text: e instanceof Error ? e.message : String(e) } }));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal settings-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={t('aiKeysTitle')}>
        <div className="settings-head">
          <div>
            <h2>{t('aiKeysTitle')}</h2>
            <p className="muted small">{t('aiKeysSubtitle')}</p>
          </div>
          <button type="button" className="icon-btn big" onClick={onClose} aria-label={t('close')}>
            <Icon name="close" />
          </button>
        </div>

        <div className="ai-keys-notice">{t('aiKeysVaultNotice')}</div>

        {loading ? (
          <p className="muted">…</p>
        ) : (
          <div className="ai-keys-list">
            {AI_PROVIDERS.map((p) => {
              const saved = byProvider.get(p.id);
              const showInput = !saved || replacing[p.id];
              const isBusy = busy === p.id;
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
                        <button type="button" className="btn tonal small" disabled={isBusy} onClick={() => handleTest(p.id)}>
                          {t('aiKeyTest')}
                        </button>
                        <button
                          type="button"
                          className="btn ghost small"
                          disabled={isBusy}
                          onClick={() => setReplacing((cur) => ({ ...cur, [p.id]: true }))}
                        >
                          {t('aiKeyReplace')}
                        </button>
                        <button type="button" className="btn ghost small" disabled={isBusy} onClick={() => handleRemove(p.id)}>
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
                        onClick={() => handleSave(p.id)}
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
                          disabled={busy === p.id}
                          onChange={(e) => handleToggleDefault(p.id, e.target.checked)}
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
    </div>
  );
}
