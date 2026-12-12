import { useState, type FormEvent } from 'react';
import type { FamilyGraph } from '../lib/graph';
import type { InviteRole, PendingUser, Profile, Role } from '../lib/supabase';
import { displayName, type MsgKey } from '../lib/i18n';
import { useLang } from '../lib/LangContext';
import { SearchBox } from './SearchBox';

interface Props {
  graph: FamilyGraph;
  profiles: Profile[];
  pendingUsers: PendingUser[];
  meId: string;
  onRole: (p: Profile, role: Role) => Promise<void>;
  onLink: (p: Profile, personId: string | null) => Promise<void>;
  onInvite: (email: string, role: InviteRole, personId: string | null) => Promise<void>;
  onDeletePending: (email: string) => Promise<void>;
  onShowPerson: (id: string) => void;
}

const ROLES: Role[] = ['pending', 'viewer', 'member', 'admin'];
const INVITE_ROLES: InviteRole[] = ['viewer', 'member', 'admin'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function UsersAdmin({
  graph, profiles, pendingUsers, meId, onRole, onLink, onInvite, onDeletePending, onShowPerson,
}: Props) {
  const { lang, t } = useLang();
  const [linking, setLinking] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Invite form state
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<InviteRole>('member');
  const [invitePersonId, setInvitePersonId] = useState<string | null>(null);
  const [pickingInvitePerson, setPickingInvitePerson] = useState(false);
  const [inviteError, setInviteError] = useState('');
  const [inviting, setInviting] = useState(false);

  const run = async (id: string, fn: () => Promise<void>) => {
    setBusy(id);
    try {
      await fn();
    } catch (e) {
      alert(String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleInvite = async (e: FormEvent) => {
    e.preventDefault();
    const email = inviteEmail.trim().toLowerCase();
    setInviteError('');

    if (!EMAIL_RE.test(email)) {
      setInviteError(t('inviteErrInvalid'));
      return;
    }
    if (pendingUsers.some((u) => u.email.toLowerCase() === email)) {
      setInviteError(t('inviteErrDupPending'));
      return;
    }
    if (profiles.some((p) => p.email?.toLowerCase() === email)) {
      setInviteError(t('inviteErrDupActive'));
      return;
    }
    const linkedPersonId = inviteRole === 'viewer' ? null : invitePersonId;
    if (
      linkedPersonId &&
      (profiles.some((p) => p.person_id === linkedPersonId) ||
        pendingUsers.some((u) => u.person_id === linkedPersonId))
    ) {
      setInviteError(t('inviteErrPersonTaken'));
      return;
    }

    setInviting(true);
    try {
      await onInvite(email, inviteRole, linkedPersonId);
      setInviteEmail('');
      setInviteRole('member');
      setInvitePersonId(null);
      setPickingInvitePerson(false);
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : String(err));
    } finally {
      setInviting(false);
    }
  };

  const formatDate = (iso: string) => {
    try {
      return new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(new Date(iso));
    } catch {
      return iso.slice(0, 10);
    }
  };

  const invitePerson = invitePersonId ? graph.get(invitePersonId) : undefined;
  // waiting accounts first
  const sorted = [...profiles].sort((a, b) => Number(b.role === 'pending') - Number(a.role === 'pending'));

  return (
    <div className="users">
      {/* 1. Invite User by Email */}
      <section className="review-group invite-card">
        <h2>{t('inviteTitle')}</h2>
        <p className="muted small">{t('inviteDesc')}</p>
        <form className="invite-form" onSubmit={handleInvite} noValidate>
          <div className="invite-fields">
            <label className="field">
              <span>{t('inviteEmail')}</span>
              <input
                type="email"
                dir="ltr"
                value={inviteEmail}
                placeholder="name@example.com"
                disabled={inviting}
                onChange={(e) => { setInviteEmail(e.target.value); setInviteError(''); }}
                required
              />
            </label>
            <label className="field narrow">
              <span>{t('inviteRole')}</span>
              <select
                value={inviteRole}
                disabled={inviting}
                onChange={(e) => {
                  const next = e.target.value as InviteRole;
                  setInviteRole(next);
                  if (next === 'viewer') {
                    setInvitePersonId(null);
                    setPickingInvitePerson(false);
                  }
                }}
              >
                {INVITE_ROLES.map((r) => (
                  <option key={r} value={r}>{t(`role_${r}` as MsgKey)}</option>
                ))}
              </select>
            </label>
          </div>

          {inviteRole !== 'viewer' && (
          <div className="user-link invite-person-row">
            <span className="lbl">{t('invitePersonOptional')}:</span>
            {invitePerson ? (
              <>
                <button type="button" className="link-btn" onClick={() => onShowPerson(invitePerson.id)}>
                  {displayName(invitePerson, lang)}
                </button>
                <button
                  type="button"
                  className="btn ghost small"
                  disabled={inviting}
                  onClick={() => setInvitePersonId(null)}
                >
                  {t('unlink')}
                </button>
              </>
            ) : pickingInvitePerson ? (
              <div className="link-search">
                <SearchBox
                  graph={graph}
                  onPick={(id) => { setInvitePersonId(id); setPickingInvitePerson(false); setInviteError(''); }}
                />
                <button type="button" className="btn ghost small" onClick={() => setPickingInvitePerson(false)}>
                  {t('cancel')}
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn small"
                disabled={inviting}
                onClick={() => setPickingInvitePerson(true)}
              >
                {t('linkPerson')}
              </button>
            )}
          </div>
          )}

          <div className="invite-actions">
            {inviteError ? <p className="error small">{inviteError}</p> : <span />}
            <button type="submit" className="btn primary" disabled={inviting}>
              + {t('inviteAdd')}
            </button>
          </div>
        </form>
      </section>

      {/* 2. Pending Users (Invited, awaiting first login) */}
      <section className="review-group waiting-user pending-users-card">
        <header className="pending-header">
          <div className="pending-title">
            <h2>{t('pendingUsersTitle')}</h2>
            <span className="pending-count">{pendingUsers.length}</span>
          </div>
          <span className="muted small">{t('pendingUsersHint')}</span>
        </header>

        {pendingUsers.length === 0 ? (
          <p className="muted small pending-empty">{t('pendingUsersEmpty')}</p>
        ) : (
          <div className="pending-table-wrap">
            <table className="pending-table">
              <thead>
                <tr>
                  <th>{t('pendingColEmail')}</th>
                  <th>{t('pendingColRole')}</th>
                  <th>{t('pendingColPerson')}</th>
                  <th>{t('pendingColInvited')}</th>
                  <th className="col-actions">{t('pendingColActions')}</th>
                </tr>
              </thead>
              <tbody>
                {pendingUsers.map((u) => {
                  const person = u.person_id ? graph.get(u.person_id) : undefined;
                  const rowKey = `pending:${u.email}`;
                  return (
                    <tr key={u.email}>
                      <td data-label={t('pendingColEmail')} className="pending-email" dir="ltr">{u.email}</td>
                      <td data-label={t('pendingColRole')}>
                        <span className={`pending-role role-${u.role}`}>{t(`role_${u.role}` as MsgKey)}</span>
                      </td>
                      <td data-label={t('pendingColPerson')}>
                        {person ? (
                          <button type="button" className="link-btn" onClick={() => onShowPerson(person.id)}>
                            {displayName(person, lang)}
                          </button>
                        ) : (
                          <span className="muted">{t('notLinked')}</span>
                        )}
                      </td>
                      <td data-label={t('pendingColInvited')} className="muted">{formatDate(u.created_at)}</td>
                      <td data-label={t('pendingColActions')} className="col-actions">
                        <button
                          type="button"
                          className="btn ghost small danger-text"
                          disabled={busy === rowKey}
                          onClick={() => run(rowKey, () => onDeletePending(u.email))}
                        >
                          {t('pendingRemove')}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 3. Registered Users */}
      <div className="users-section-head">
        <h3>{t('registeredUsersTitle')}</h3>
        <span className="pending-count neutral">{sorted.length}</span>
      </div>

      {sorted.map((p) => {
        const person = p.person_id ? graph.get(p.person_id) : undefined;
        const claim = p.claim ?? {};
        const typed = [
          [claim.firstNameHe, claim.lastNameHe].filter(Boolean).join(' '),
          [claim.firstName, claim.lastName].filter(Boolean).join(' '),
          claim.father && `${t('fatherName')}: ${claim.father}`,
          claim.mother && `${t('motherName')}: ${claim.mother}`,
        ].filter(Boolean).join(' · ');
        return (
          <section key={p.user_id} className={`review-group user-row${p.role === 'pending' ? ' waiting-user' : ''}`}>
            <header>
              {p.avatar_url
                ? <img className="user-avatar" src={p.avatar_url} alt="" referrerPolicy="no-referrer" />
                : <span className="user-avatar" />}
              <div className="user-id">
                <h2>{p.display_name || p.email}{p.user_id === meId && <span className="muted"> ({t('you')})</span>}</h2>
                <span className="muted small" dir="ltr">{p.email}</span>
              </div>
              <label className="field narrow">
                <span>{t('role')}</span>
                <select value={p.role} disabled={busy === p.user_id} onChange={(e) => run(p.user_id, () => onRole(p, e.target.value as Role))}>
                  {ROLES.map((r) => <option key={r} value={r}>{t(`role_${r}` as MsgKey)}</option>)}
                </select>
              </label>
            </header>
            {typed && <p className="small"><span className="lbl">{t('typedNames')}:</span> {typed}</p>}
            <div className="user-link">
              {person ? (
                <>
                  <span className="lbl">{t('linkedTo')}:</span>
                  <button className="link-btn" onClick={() => onShowPerson(person.id)}>{displayName(person, lang)}</button>
                  <button className="btn ghost small" disabled={busy === p.user_id} onClick={() => run(p.user_id, () => onLink(p, null))}>{t('unlink')}</button>
                </>
              ) : (
                <span className="muted">{t('notLinked')}</span>
              )}
              {linking === p.user_id ? (
                <div className="link-search">
                  <SearchBox graph={graph} onPick={(id) => { setLinking(null); run(p.user_id, () => onLink(p, id)); }} />
                  <button className="btn ghost small" onClick={() => setLinking(null)}>{t('cancel')}</button>
                </div>
              ) : (
                <button className="btn small" onClick={() => setLinking(p.user_id)}>{t('linkPerson')}</button>
              )}
              {p.role === 'pending' && (
                <button className="btn approve small" disabled={busy === p.user_id} onClick={() => run(p.user_id, () => onRole(p, 'member'))}>✓ {t('approveUser')}</button>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
