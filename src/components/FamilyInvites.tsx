import { useState } from 'react';
import type { FamilyGraph } from '../lib/graph';
import type { RelationFinder } from '../lib/relation';
import type { TreeInvite, TreeMemberDetail, TreeRole } from '../lib/supabase';
import { buildInviteUrl, buildWhatsAppShareUrl, renderInviteQrDataUrl } from '../lib/invites';
import { formatAbuseError } from '../lib/quotas';
import { displayName, relationLabel, type MsgKey } from '../lib/i18n';
import { useLang } from '../lib/LangContext';

interface Props {
  treeName: string;
  graph: FamilyGraph;
  relations?: RelationFinder;
  meId: string;
  members: TreeMemberDetail[];
  invites: TreeInvite[];
  onCreateInvite: (role: TreeRole) => Promise<TreeInvite>;
  onRevokeInvite: (inviteId: string) => Promise<void>;
  onChangeMemberRole: (userId: string, role: TreeRole) => Promise<void>;
  onRemoveMember: (userId: string) => Promise<void>;
  onShowPerson: (personId: string) => void;
}

const TREE_ROLES: TreeRole[] = ['viewer', 'editor', 'owner'];
const INVITE_ROLES: TreeRole[] = ['viewer', 'editor'];

export function FamilyInvites({
  treeName,
  graph,
  relations,
  meId,
  members,
  invites,
  onCreateInvite,
  onRevokeInvite,
  onChangeMemberRole,
  onRemoveMember,
  onShowPerson,
}: Props) {
  const { lang, t } = useLang();
  const [defaultRole, setDefaultRole] = useState<TreeRole>('viewer');
  const [creating, setCreating] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [qrModal, setQrModal] = useState<{ url: string; dataUrl: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState('');

  const ownerCount = members.filter((m) => m.role === 'owner').length;

  const handleCreate = async () => {
    setCreating(true);
    setErr('');
    try {
      await onCreateInvite(defaultRole);
    } catch (e) {
      setErr(formatAbuseError(e, t));
    } finally {
      setCreating(false);
    }
  };

  const copyLink = async (inv: TreeInvite) => {
    const url = buildInviteUrl(inv.code);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(inv.id);
      window.setTimeout(() => setCopiedId((cur) => (cur === inv.id ? null : cur)), 2000);
    } catch {
      window.prompt(t('copyLink'), url);
    }
  };

  const openQr = async (inv: TreeInvite) => {
    const url = buildInviteUrl(inv.code);
    const dataUrl = await renderInviteQrDataUrl(url);
    setQrModal({ url, dataUrl });
  };

  const run = async (id: string, fn: () => Promise<void>) => {
    setBusyId(id);
    setErr('');
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="family-mgmt">
      {/* Shareable Invite Links (Copy, WhatsApp, QR) */}
      <section className="review-group invite-card">
        <h2>{t('inviteFamilyTitle')}</h2>
        <p className="muted small">{t('inviteFamilyDesc')}</p>

        <div className="invite-link-controls">
          <label className="field narrow">
            <span>{t('newPeopleJoinAs')}</span>
            <select
              value={defaultRole}
              disabled={creating}
              onChange={(e) => setDefaultRole(e.target.value as TreeRole)}
            >
              {INVITE_ROLES.map((r) => (
                <option key={r} value={r}>{t(`treeRole_${r}` as MsgKey)}</option>
              ))}
            </select>
          </label>
          <button type="button" className="btn primary" disabled={creating} onClick={handleCreate}>
            {t('createInviteLink')}
          </button>
        </div>

        {err && <p className="error">{err}</p>}

        {invites.length > 0 && (
          <div className="invite-link-list">
            {invites.map((inv) => {
              const url = buildInviteUrl(inv.code);
              const waHref = buildWhatsAppShareUrl(url, t('inviteShareMsg', { tree: treeName }));
              return (
                <div key={inv.id} className="invite-link-row">
                  <div className="invite-link-meta">
                    <span className="role-chip">{t(`treeRole_${inv.role}` as MsgKey)}</span>
                    <code className="invite-link-url" dir="ltr">{url}</code>
                    <span className="muted small">{t('inviteUses', { n: String(inv.uses_count) })}</span>
                  </div>
                  <div className="invite-link-actions">
                    <button type="button" className="btn tonal small" onClick={() => copyLink(inv)}>
                      {copiedId === inv.id ? t('copied') : t('copyLink')}
                    </button>
                    <a className="btn tonal small" href={waHref} target="_blank" rel="noreferrer">
                      {t('shareWhatsApp')}
                    </a>
                    <button type="button" className="btn tonal small" onClick={() => openQr(inv)}>
                      {t('showQr')}
                    </button>
                    <button
                      type="button"
                      className="btn ghost small"
                      disabled={busyId === inv.id}
                      onClick={() => run(inv.id, () => onRevokeInvite(inv.id))}
                    >
                      {t('revoke')}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Tree Members & 3-Role Permissions */}
      {members.length > 0 && (
        <section className="review-group">
          <h2>{t('familyMembersTitle')} ({members.length})</h2>
          <div className="role-summary">
            <span><b>{t('treeRole_viewer')}:</b> {t('treeRoleDesc_viewer')}</span>
            <span><b>{t('treeRole_editor')}:</b> {t('treeRoleDesc_editor')}</span>
            <span><b>{t('treeRole_owner')}:</b> {t('treeRoleDesc_owner')}</span>
          </div>
          <div className="family-member-list">
            {members.map((m) => {
              const linked = m.person_id ? graph.get(m.person_id) : undefined;
              const rel = m.person_id ? relationLabel(relations?.get(m.person_id), lang) : '';
              const isLastOwner = m.role === 'owner' && ownerCount <= 1;
              return (
                <div key={m.user_id} className="family-member-row">
                  <div className="family-member-info">
                    <b>{m.display_name || m.email || m.user_id.slice(0, 8)}</b>
                    {m.email && <span className="muted small" dir="ltr">{m.email}</span>}
                    {linked && (
                      <button type="button" className="link-btn small" onClick={() => onShowPerson(linked.id)}>
                        {displayName(linked, lang)}{rel ? ` · ${rel}` : ''}
                      </button>
                    )}
                  </div>
                  <div className="family-member-controls">
                    <select
                      aria-label={t('inviteRole')}
                      value={m.role}
                      disabled={busyId === m.user_id || isLastOwner}
                      onChange={(e) => run(m.user_id, () => onChangeMemberRole(m.user_id, e.target.value as TreeRole))}
                    >
                      {TREE_ROLES.map((r) => (
                        <option key={r} value={r}>{t(`treeRole_${r}` as MsgKey)}</option>
                      ))}
                    </select>
                    {m.user_id !== meId && !isLastOwner && (
                      <button
                        type="button"
                        className="btn ghost small"
                        disabled={busyId === m.user_id}
                        onClick={() => run(m.user_id, () => onRemoveMember(m.user_id))}
                      >
                        {t('remove')}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* QR Code Modal */}
      {qrModal && (
        <div className="modal-backdrop" onClick={() => setQrModal(null)}>
          <div className="modal qr-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={t('showQr')}>
            <h3>{t('inviteFamilyTitle')}</h3>
            <img className="qr-img" src={qrModal.dataUrl} alt={qrModal.url} width={240} height={240} />
            <code className="invite-link-url" dir="ltr">{qrModal.url}</code>
            <div className="modal-actions">
              <button type="button" className="btn primary" onClick={() => setQrModal(null)}>{t('close')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
