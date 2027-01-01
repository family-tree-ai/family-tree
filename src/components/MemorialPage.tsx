import { useEffect, useState, type ReactNode } from 'react';
import type { FamilyData, LifeEvent, Person } from '../types';
import {
  buildLocalMemorial,
  buildMemorialUrl,
  type PublicMemorialData,
  type PublicMemorialRelative,
} from '../lib/memorial';
import { cloudStore } from '../data/cloudStore';
import {
  factLabel,
  formatDate,
  fullName,
  hebrewDate,
  lifeSpan,
  nameParts,
  nativeLangOf,
  nicknameOf,
  otherName,
} from '../lib/i18n';
import { useLang } from '../lib/LangContext';
import { nativeLangDir, nativeLangLabel } from '../lib/nativeLangs';
import { supportMailto } from '../lib/config';
import { Avatar } from './Avatar';
import { Icon } from './Icons';

interface Props {
  treeId: string;
  personId: string;
  langSelect?: ReactNode;
  localData?: FamilyData;
  localTribute?: string | null;
  localPublishedIds?: Set<string>;
  onBack: () => void;
  onOpenMemorial: (treeId: string, personId: string) => void;
}

export function MemorialPage({
  treeId,
  personId,
  langSelect,
  localData,
  localTribute,
  localPublishedIds,
  onBack,
  onOpenMemorial,
}: Props) {
  const { lang, t } = useLang();
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [memorial, setMemorial] = useState<PublicMemorialData | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setCopied(false);

    if (treeId === 'local' && localData) {
      const built = buildLocalMemorial(localData, personId, {
        treeId: 'local',
        treeName: t('appTitle'),
        tribute: localTribute,
        publishedIds: localPublishedIds,
      });
      setMemorial(built);
      setState('ready');
      return;
    }

    setState('loading');
    cloudStore
      .getPublicMemorial(treeId, personId)
      .then((res) => {
        if (!cancelled) {
          setMemorial(res);
          setState('ready');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMemorial({ found: false });
          setState('error');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [treeId, personId, localData, localTribute, localPublishedIds, t]);

  const person = memorial?.found ? memorial.person : undefined;
  const shownName = person ? fullName(person as Person, lang) : '';

  useEffect(() => {
    if (shownName) {
      document.title = `${shownName} — ${t('memorialPageTitle')} · ${t('appTitle')}`;
    }
  }, [shownName, t]);

  const shareUrl = buildMemorialUrl(treeId, personId);
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // Fallback: prompt
      window.prompt(t('memorialCopyLink'), shareUrl);
    }
  };

  const renderEvent = (labelKey: 'born' | 'died' | 'buried', icon: string, ev?: LifeEvent, extra?: string) => {
    if (!ev?.date && !ev?.place && !extra) return null;
    const d = formatDate(ev, lang);
    const heb = hebrewDate(ev);
    return (
      <div className="memorial-event">
        <Icon name={icon} size={20} />
        <div>
          <div className="memorial-event-label">{t(labelKey)}</div>
          {(d || heb) && (
            <div className="memorial-event-value">
              {d}
              {heb && <span className="muted"> · {heb}</span>}
            </div>
          )}
          {ev?.place && <div className="muted small">{ev.place}</div>}
          {extra && <div className="muted small">{extra}</div>}
        </div>
      </div>
    );
  };

  const renderRelatives = (titleKey: 'parents' | 'partners' | 'children', list?: PublicMemorialRelative[]) => {
    if (!list || list.length === 0) return null;
    return (
      <div className="memorial-rel-group">
        <h3>{t(titleKey)}</h3>
        <div className="memorial-rel-chips">
          {list.map((rel) => {
            const relPerson = { ...rel, deceased: true } as Person;
            const label = fullName(relPerson, lang);
            const years = [rel.birthYear, rel.deathYear].filter(Boolean).join('–');
            const body = (
              <>
                <b>{label}</b>
                {years && <span className="muted small"> ({years})</span>}
              </>
            );
            return rel.hasMemorial ? (
              <button
                key={rel.id}
                type="button"
                className="memorial-rel-chip clickable"
                onClick={() => onOpenMemorial(treeId, rel.id)}
              >
                <Icon name="local_florist" size={16} />
                <span>{body}</span>
              </button>
            ) : (
              <span key={rel.id} className="memorial-rel-chip">
                {body}
              </span>
            );
          })}
        </div>
      </div>
    );
  };

  const other = person ? otherName(person as Person, lang) : null;
  const otherScript = other && other.text !== shownName ? other.text : '';
  const { née } = person ? nameParts(person as Person, lang) : { née: '' };
  const nick = person ? nicknameOf(person as Person, lang) : '';
  const span = person ? lifeSpan(person as Person, lang) : '';
  const docs = (person?.documents ?? []).filter((d) => !d.fromSource);
  const hasFamily = Boolean(
    (memorial?.deceasedParents?.length ?? 0) +
      (memorial?.deceasedSpouses?.length ?? 0) +
      (memorial?.deceasedChildren?.length ?? 0),
  );

  return (
    <div className="memorial-page">
      <header className="memorial-topbar no-print">
        <button type="button" className="btn ghost small" onClick={onBack}>
          <Icon name="arrowBack" size={18} />
          <span>{t('memorialBackToApp')}</span>
        </button>
        <div className="memorial-topbar-actions">
          {langSelect}
          {person && (
            <>
              <button type="button" className="btn tonal small" onClick={copyLink}>
                <Icon name="share" size={16} />
                <span>{copied ? t('memorialLinkCopied') : t('memorialCopyLink')}</span>
              </button>
              <button type="button" className="btn ghost small" onClick={() => window.print()}>
                <Icon name="doc" size={16} />
                <span>{t('memorialPrint')}</span>
              </button>
            </>
          )}
        </div>
      </header>

      <main className="memorial-main">
        {state === 'loading' ? (
          <div className="memorial-card memorial-empty">…</div>
        ) : !person ? (
          <section className="memorial-card memorial-empty">
            <Icon name="local_florist" size={40} />
            <h1>{t('memorialNotFoundTitle')}</h1>
            <p className="muted">{t('memorialNotFoundBody')}</p>
            <button type="button" className="btn primary" onClick={onBack}>
              {t('memorialBackToApp')}
            </button>
          </section>
        ) : (
          <article className="memorial-card">
            <div className="memorial-kicker">
              <Icon name="local_florist" size={16} />
              <span>{t('memorialInMemoryOf')}</span>
              {memorial?.treeName && <span className="muted"> · {memorial.treeName}</span>}
            </div>

            <div className="memorial-hero">
              <Avatar person={person as Person} size={112} />
              <div className="memorial-hero-text">
                <h1>{shownName}</h1>
                {otherScript && other && (
                  <div className="other-name">
                    <span dir={other.native ? nativeLangDir(nativeLangOf(person as Person)) : 'ltr'}>
                      {otherScript}
                    </span>
                    <span className="name-lang">
                      {other.native ? nativeLangLabel(nativeLangOf(person as Person)) : t('latinChip')}
                    </span>
                  </div>
                )}
                {(née || nick) && (
                  <p className="muted small" style={{ margin: '4px 0 0' }}>
                    {[née ? `${t('née')} ${née}` : '', nick ? `"${nick}"` : ''].filter(Boolean).join(' · ')}
                  </p>
                )}
                {span && <div className="memorial-span">{span}</div>}
              </div>
            </div>

            {memorial?.tribute && (
              <blockquote className="memorial-tribute">
                <p>{memorial.tribute}</p>
              </blockquote>
            )}

            {(person.birth || person.death || person.burial) && (
              <section className="memorial-section">
                <h2>{t('detailsTab')}</h2>
                <div className="memorial-events">
                  {renderEvent('born', 'cake', person.birth)}
                  {renderEvent(
                    'died',
                    'local_florist',
                    person.death,
                    person.death?.cause ? `${t('cause')}: ${person.death.cause}` : undefined,
                  )}
                  {renderEvent('buried', 'location_on', person.burial)}
                </div>
              </section>
            )}

            {person.bio && (
              <section className="memorial-section">
                <h2>{t('bio')}</h2>
                <p className="memorial-bio">{person.bio}</p>
              </section>
            )}

            {person.facts && person.facts.length > 0 && (
              <section className="memorial-section">
                <dl className="memorial-facts">
                  {person.facts.map((f, idx) => (
                    <div key={`${f.label}-${idx}`} className="memorial-fact-row">
                      <dt>{factLabel(lang, f.label)}</dt>
                      <dd>{f.value}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}

            {docs.length > 0 && (
              <section className="memorial-section">
                <h2>{t('docsShort')}</h2>
                <div className="memorial-docs">
                  {docs.map((d) => (
                    <a
                      key={d.id}
                      className="memorial-doc-item"
                      href={d.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {d.kind === 'image' ? (
                        <img src={d.url} alt={d.title || shownName} loading="lazy" />
                      ) : (
                        <div className="memorial-doc-placeholder">
                          <Icon name="doc" size={28} />
                        </div>
                      )}
                      <span>{d.title || t('docsShort')}</span>
                    </a>
                  ))}
                </div>
              </section>
            )}

            {hasFamily && (
              <section className="memorial-section">
                <h2>{t('memorialDeceasedFamily')}</h2>
                {renderRelatives('parents', memorial?.deceasedParents)}
                {renderRelatives('partners', memorial?.deceasedSpouses)}
                {renderRelatives('children', memorial?.deceasedChildren)}
              </section>
            )}

            <div className="memorial-privacy-note">
              <Icon name="info" size={16} />
              <span>{t('memorialPrivacyNote')}</span>
            </div>
          </article>
        )}
      </main>

      <footer className="landing-footer no-print">
        <a href={`${import.meta.env.BASE_URL}privacy.html`} target="_blank" rel="noreferrer">{t('privacyReadPolicy')}</a>
        <span>·</span>
        <a href={`${import.meta.env.BASE_URL}terms.html`} target="_blank" rel="noreferrer">{t('privacyReadTerms')}</a>
        <span>·</span>
        <a href={supportMailto('My Family Tree — Support')}>{t('landingSupportEmail')}</a>
      </footer>
    </div>
  );
}
