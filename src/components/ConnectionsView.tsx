import { useMemo, useState } from 'react';
import type { ConnectionPersonSnapshot, TreeConnectionEntry } from '../lib/supabase';
import { useLang } from '../lib/LangContext';
import { Icon } from './Icons';

interface Props {
  connections: TreeConnectionEntry[];
  isOwner: boolean;
  onDecide: (connectionId: string, decision: 'approve' | 'reject' | 'disconnect') => Promise<void>;
  onOpenInTree: (personId: string) => void;
}

function formatNamePair(p: ConnectionPersonSnapshot | null): { primary: string; secondary?: string } {
  if (!p) return { primary: '—' };
  const latin = [p.firstName, p.lastName].filter(Boolean).join(' ').trim();
  const native = [p.firstNameHe, p.lastNameHe].filter(Boolean).join(' ').trim();
  if (native && latin && native.toLowerCase() !== latin.toLowerCase()) {
    return { primary: native, secondary: latin };
  }
  return { primary: latin || native || '—' };
}

function PersonCompareCard({
  treeLabel,
  treeName,
  person,
  highlight,
}: {
  treeLabel: string;
  treeName: string;
  person: ConnectionPersonSnapshot | null;
  highlight?: 'mine' | 'other';
}) {
  const { t } = useLang();
  const names = formatNamePair(person);
  const birthLine = [person?.birthDate, person?.birthPlace].filter(Boolean).join(' · ');
  const deathLine = [person?.deathDate, person?.deathPlace].filter(Boolean).join(' · ');
  const spouses = (person?.spouses ?? []).filter(Boolean);
  const children = (person?.children ?? []).filter(Boolean);
  const parents = (person?.parents ?? []).filter(Boolean);

  return (
    <div className={`conn-side-card${highlight === 'other' ? ' other' : ''}`}>
      <div className="conn-side-head">
        <span className="conn-side-eyebrow">{treeLabel}</span>
        <strong className="conn-side-tree">{treeName}</strong>
      </div>
      <div className="conn-side-name" dir="auto">
        <span className="conn-person-primary">{names.primary}</span>
        {names.secondary && <span className="conn-person-secondary" dir="ltr">{names.secondary}</span>}
      </div>
      <dl className="conn-facts">
        <div>
          <dt>{t('born')}</dt>
          <dd dir="auto">{birthLine || '—'}</dd>
        </div>
        <div>
          <dt>{t('died')}</dt>
          <dd dir="auto">{deathLine || t('deceased')}</dd>
        </div>
        {spouses.length > 0 && (
          <div>
            <dt>{t('partners')}</dt>
            <dd dir="auto">{spouses.join(', ')}</dd>
          </div>
        )}
        {children.length > 0 && (
          <div>
            <dt>{t('children')}</dt>
            <dd dir="auto">{children.slice(0, 6).join(', ')}</dd>
          </div>
        )}
        {parents.length > 0 && (
          <div>
            <dt>{t('parents')}</dt>
            <dd dir="auto">{parents.join(', ')}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}

export function ConnectionsView({ connections, isOwner, onDecide, onOpenInTree }: Props) {
  const { t } = useLang();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const { pending, linked } = useMemo(() => {
    const pend: TreeConnectionEntry[] = [];
    const lnk: TreeConnectionEntry[] = [];
    for (const c of connections) {
      if (c.status === 'linked') lnk.push(c);
      else if (c.status === 'suggested' || c.status === 'source_approved' || c.status === 'target_approved') {
        pend.push(c);
      }
    }
    return { pending: pend, linked: lnk };
  }, [connections]);

  const featured = useMemo(() => {
    if (selectedId) {
      const match = pending.find((c) => c.id === selectedId);
      if (match) return match;
    }
    return pending[0] ?? null;
  }, [pending, selectedId]);

  const others = useMemo(
    () => (featured ? pending.filter((c) => c.id !== featured.id) : []),
    [pending, featured],
  );

  const runDecision = async (id: string, decision: 'approve' | 'reject' | 'disconnect') => {
    setBusyId(id);
    setError('');
    try {
      await onDecide(id, decision);
      if (selectedId === id) setSelectedId(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="review">
      <div className="review-inner conn-page">
        <header className="conn-header">
          <div>
            <h2>{t('connectTitle')}</h2>
            <p className="muted">{t('connectSubtitle')}</p>
          </div>
          <span className="conn-privacy-pill">
            <Icon name="check" size={16} />
            {t('connectDeceasedOnlyBadge')}
          </span>
        </header>

        {error && <div className="conn-error" role="alert">{error}</div>}

        {featured && isOwner ? (
          <section className="conn-featured-card" aria-label={t('connectPossibleTitle')}>
            <div className="conn-featured-top">
              <div>
                <span className="conn-section-label">{t('connectPossibleTitle')}</span>
                <div className="conn-badges">
                  <span className="conn-confidence-badge">
                    {t('connectConfidence', { n: String(Math.round(featured.match_score ?? 0)) })}
                  </span>
                  {featured.ai_verified && (
                    <span className="conn-ai-badge">{t('connectAiVerified')}</span>
                  )}
                  {featured.other_approved && !featured.my_approved && (
                    <span className="conn-waiting-badge ready">{t('connectOtherApproved')}</span>
                  )}
                  {featured.my_approved && !featured.other_approved && (
                    <span className="conn-waiting-badge">{t('connectWaitingOther')}</span>
                  )}
                </div>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => onOpenInTree(featured.my_person_id)}
              >
                <Icon name="tree" size={18} />
                <span>{t('connectViewInTree')}</span>
              </button>
            </div>

            <div className="conn-compare-grid">
              <PersonCompareCard
                treeLabel={t('connectYourTree')}
                treeName={featured.my_tree_name}
                person={featured.my_person}
                highlight="mine"
              />
              <PersonCompareCard
                treeLabel={t('connectMatchedTree')}
                treeName={featured.other_tree_name}
                person={featured.other_person}
                highlight="other"
              />
            </div>

            {(featured.match_details?.reasons?.length ?? 0) > 0 && (
              <div className="conn-reasons">
                <h3>{t('connectWhyTitle')}</h3>
                <ul>
                  {featured.match_details.reasons!.map((r, i) => (
                    <li key={i} className={`conn-reason ${r.kind}`}>
                      <Icon name={r.kind === 'match' ? 'check' : 'info'} size={18} />
                      <span>{r.detail}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="conn-rules-box">
              <h3>{t('connectRulesTitle')}</h3>
              <ul>
                <li>{t('connectRuleOwnTree')}</li>
                <li>{t('connectRuleDeceasedOnly')}</li>
                <li>{t('connectRuleLivingPrivate')}</li>
                <li>{t('connectRuleReversible')}</li>
              </ul>
            </div>

            <div className="conn-actions">
              {!featured.my_approved ? (
                <>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busyId === featured.id}
                    onClick={() => runDecision(featured.id, 'approve')}
                  >
                    <Icon name="link" size={18} />
                    <span>
                      {featured.other_approved ? t('connectYesLinkNow') : t('connectYesAsk')}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busyId === featured.id}
                    onClick={() => runDecision(featured.id, 'reject')}
                  >
                    <Icon name="close" size={18} />
                    <span>{t('connectNotSame')}</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn"
                  disabled={busyId === featured.id}
                  onClick={() => runDecision(featured.id, 'disconnect')}
                >
                  <Icon name="linkOff" size={18} />
                  <span>{t('connectWithdraw')}</span>
                </button>
              )}
            </div>
          </section>
        ) : (
          linked.length === 0 && (
            <section className="conn-empty">
              <Icon name="link" size={36} />
              <h3>{t('connectEmptyTitle')}</h3>
              <p className="muted">{t('connectEmptyBody')}</p>
            </section>
          )
        )}

        {others.length > 0 && isOwner && (
          <section className="conn-list-section">
            <h3>{t('connectOtherPossible', { n: String(others.length) })}</h3>
            <div className="conn-list">
              {others.map((c) => {
                const mine = formatNamePair(c.my_person);
                const theirs = formatNamePair(c.other_person);
                return (
                  <button
                    key={c.id}
                    type="button"
                    className="conn-list-row"
                    onClick={() => setSelectedId(c.id)}
                  >
                    <div className="conn-list-main">
                      <strong>{mine.primary}</strong>
                      <span className="muted">
                        ↔ {theirs.primary} · {c.other_tree_name}
                      </span>
                    </div>
                    <span className="conn-confidence-badge small">
                      {Math.round(c.match_score ?? 0)}%
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {linked.length > 0 && (
          <section className="conn-list-section">
            <h3>{t('connectLinkedTitle', { n: String(linked.length) })}</h3>
            <div className="conn-list">
              {linked.map((c) => {
                const mine = formatNamePair(c.my_person);
                return (
                  <div key={c.id} className="conn-linked-row">
                    <div className="conn-list-main">
                      <strong>{c.other_tree_name}</strong>
                      <span className="muted">
                        {t('connectSharedAncestor', { name: mine.primary })}
                      </span>
                    </div>
                    <div className="conn-linked-actions">
                      <button
                        type="button"
                        className="btn"
                        onClick={() => onOpenInTree(c.my_person_id)}
                      >
                        <Icon name="tree" size={18} />
                        <span>{t('connectViewInTree')}</span>
                      </button>
                      {isOwner && (
                        <button
                          type="button"
                          className="btn danger"
                          disabled={busyId === c.id}
                          onClick={() => runDecision(c.id, 'disconnect')}
                        >
                          <Icon name="linkOff" size={18} />
                          <span>{t('connectDisconnect')}</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
