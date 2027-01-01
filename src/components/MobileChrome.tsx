import { useEffect, useState, type ReactNode } from 'react';
import type { Side } from '../types';
import { LANGS, type Lang } from '../lib/i18n';
import { THEME_MODES, type ThemeMode } from '../lib/theme';
import { useLang } from '../lib/LangContext';
import { Icon } from './Icons';

/* App chrome in Material style: account menu, filter chips, navigation rail / bottom bar. */

interface MenuProps {
  avatarUrl?: string | null;
  initials: string;
  name?: string;
  email?: string | null;
  roleLabel?: string;
  badge: number;
  onMyCard?: () => void;
  /** Active tree switcher (shown only when the user belongs to multiple trees) */
  treeSwitcher?: {
    trees: { id: string; name: string }[];
    activeId: string;
    onSelect: (treeId: string) => void;
  };
  /** "export my data" (signed-in family members) */
  onExport?: () => void;
  /** "AI research keys" (signed-in cloud users) */
  onAiKeys?: () => void;
  /** Create a new family tree or import GEDCOM (signed-in cloud users) */
  onCreateTree?: () => void;
  /** Cloud AI Research Runner (any signed-in tree member) */
  onResearchRunner?: () => void;
  /** Platform-level System Admin console (only shown to designated system_admins) */
  onSystemAdmin?: () => void;
  admin?: { label: string; onClick: () => void };
  onLang: (l: Lang) => void;
  /** Light / Dark / Auto theme switcher */
  theme?: { mode: ThemeMode; set: (m: ThemeMode) => void };
  /** "translate content automatically" (only offered where the browser can translate) */
  autoTranslate?: { on: boolean; set: (v: boolean) => void };
  onSignOut?: () => void;
}

/** The avatar at the end of the search bar and its account card. */
export function AccountMenu({ avatarUrl, initials, name, email, roleLabel, badge, onMyCard, treeSwitcher, onExport, onCreateTree, onAiKeys, onResearchRunner, onSystemAdmin, admin, onLang, theme, autoTranslate, onSignOut }: MenuProps) {
  const { lang, t } = useLang();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  const run = (fn: () => void) => () => { setOpen(false); fn(); };
  const face = avatarUrl ? (
    <img src={avatarUrl} alt="" referrerPolicy="no-referrer" />
  ) : name ? (
    <span className="m-menu-initials">{initials}</span>
  ) : (
    <Icon name="menu" />
  );
  return (
    <div className="m-menu">
      <button className="m-menu-btn" onClick={() => setOpen(!open)} aria-label={t('menu')} aria-expanded={open}>
        {face}
        {badge > 0 && <span className="m-menu-badge">{badge}</span>}
      </button>
      {open && (
        <>
          <div className="m-menu-scrim" onClick={() => setOpen(false)} />
          <div className="m-menu-pop" role="dialog" aria-label={t('menu')}>
            <div className="m-menu-head">
              <button className="icon-btn big" onClick={() => setOpen(false)} aria-label={t('close')}><Icon name="close" /></button>
              <span>{t('appTitle')}</span>
            </div>
            {name && (
              <div className="m-menu-who">
                <span className="m-menu-face">{face}</span>
                <div>
                  <b>{name}</b>
                  {email && <span className="muted" dir="ltr">{email}</span>}
                </div>
                {roleLabel && <span className="role-chip">{roleLabel}</span>}
              </div>
            )}
            {treeSwitcher && treeSwitcher.trees.length > 1 && (
              <label className="m-menu-item static">
                <Icon name="tree" />
                <span>{t('switchTree')}</span>
                <select
                  className="m-tree-select"
                  value={treeSwitcher.activeId}
                  onChange={(e) => { setOpen(false); treeSwitcher.onSelect(e.target.value); }}
                  aria-label={t('switchTree')}
                >
                  {treeSwitcher.trees.map((tr) => (
                    <option key={tr.id} value={tr.id}>{tr.name}</option>
                  ))}
                </select>
              </label>
            )}
            {onMyCard && (
              <button className="m-menu-item" onClick={run(onMyCard)}><Icon name="badge" /><span>{t('myCard')}</span></button>
            )}
            {onExport && (
              <button className="m-menu-item" onClick={run(onExport)}><Icon name="download" /><span>{t('exportData')}</span></button>
            )}
            {onCreateTree && (
              <button className="m-menu-item" onClick={run(onCreateTree)}><Icon name="plus" /><span>{t('menuCreateTree')}</span></button>
            )}
            {onResearchRunner && (
              <button className="m-menu-item" onClick={run(onResearchRunner)}><Icon name="search" /><span>{t('researchRunnerTitle')}</span></button>
            )}
            {onAiKeys && (
              <button className="m-menu-item" onClick={run(onAiKeys)}><Icon name="manage" /><span>{t('settingsTitle')}</span></button>
            )}
            {onSystemAdmin && (
              <button className="m-menu-item" onClick={run(onSystemAdmin)}><Icon name="shield" /><span>{t('sysAdminTitle')}</span></button>
            )}
            {admin && (
              <button className="m-menu-item" onClick={run(admin.onClick)}>
                <Icon name="manage" /><span>{admin.label}</span>
                {badge > 0 && <span className="badge">{badge}</span>}
              </button>
            )}
            <div className="m-menu-item static">
              <Icon name="globe" />
              <span>{t('language')}</span>
              <span className="m-lang">
                {LANGS.map((l) => (
                  <button key={l.code} className={l.code === lang ? 'on' : ''} onClick={() => onLang(l.code)}>{l.label}</button>
                ))}
              </span>
            </div>
            {theme && (
              <div className="m-menu-item static">
                <Icon name="theme" />
                <span>{t('theme')}</span>
                <span className="m-lang" role="group" aria-label={t('theme')}>
                  {THEME_MODES.map((m) => (
                    <button
                      key={m}
                      className={m === theme.mode ? 'on' : ''}
                      aria-pressed={m === theme.mode}
                      onClick={() => theme.set(m)}
                    >
                      {t(m === 'system' ? 'themeAuto' : m === 'light' ? 'themeLight' : 'themeDark')}
                    </button>
                  ))}
                </span>
              </div>
            )}
            {autoTranslate && (
              <label className="m-menu-item static m-translate" title={t('autoTranslateHint')}>
                <span className="m-translate-text"><span>{t('autoTranslate')}</span><small className="muted">{t('autoTranslateHint')}</small></span>
                <input type="checkbox" role="switch" className="switch" checked={autoTranslate.on} onChange={(e) => autoTranslate.set(e.target.checked)} />
              </label>
            )}
            {onSignOut && (
              <button className="m-menu-item" onClick={run(onSignOut)}><Icon name="signOut" /><span>{t('signOut')}</span></button>
            )}
            <div className="m-menu-foot">
              <a className="m-menu-privacy" href={`${import.meta.env.BASE_URL}privacy.html`} target="_blank" rel="noreferrer">{t('privacy')}</a>
              <span aria-hidden="true">·</span>
              <span className="m-menu-ver" dir="ltr">v{__APP_VERSION__}</span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

const SIDE_KEY = { all: 'sideAll', father: 'sideFather', mother: 'sideMother' } as const;

interface FilterProps {
  side: Side;
  up: number;
  down: number;
  /** the generations that exist above / below the person in the middle (the steppers stop there) */
  maxUp: number;
  maxDown: number;
  /** the map has no generations */
  showDepth: boolean;
  onSide: (s: Side) => void;
  onUp: (n: number) => void;
  onDown: (n: number) => void;
}

/** "Every generation" is stored as a large number, so it stays "all" when the person in the middle changes. */
export const ALL_GENS = 99;

/** Filter chips over the tree / map: back to me, which side of the family, and how many generations. */
export function FilterChips(props: FilterProps & { onMe?: () => void; extra?: ReactNode }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const { side, up, down, maxUp, maxDown, showDepth, onSide, onMe, extra } = props;
  const shown = (v: number, max: number) => (v >= max ? t('allGens') : String(v));
  return (
    <div className="chips-bar" role="toolbar">
      {(['all', 'father', 'mother'] as Side[]).map((s) => (
        <button key={s} className={`chip${side === s ? ' on' : ''}`} onClick={() => onSide(s)} aria-pressed={side === s}>
          {side === s && <Icon name="check" size={18} />}
          {t(SIDE_KEY[s])}
        </button>
      ))}
      {showDepth && (
        <button className="chip" onClick={() => setOpen(true)} aria-label={t('treeView')}>
          <Icon name="filter" size={18} />
          <span dir="ltr">{shown(up, maxUp)} ↑ · {shown(down, maxDown)} ↓</span>
        </button>
      )}
      {onMe && (
        <button className="chip me-chip" onClick={onMe} aria-label={t('backToMe')} title={t('backToMe')}>
          <Icon name="target" size={18} />
          <span className="chip-label">{t('backToMe')}</span>
        </button>
      )}
      {extra}
      {open && <FilterSheet {...props} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** A generations stepper with no fixed ceiling: it stops at the last generation that exists, shown as "all". */
function Stepper({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (n: number) => void }) {
  const { t } = useLang();
  const top = Math.max(min, max);
  const v = Math.min(value, top);
  const all = value >= top;
  return (
    <div className="sheet-row">
      <span>{label}</span>
      <span className="stepper">
        <button className="step" disabled={v <= min} onClick={() => onChange(v - 1)} aria-label={t('less')}><Icon name="minus" /></button>
        <b>{all ? `${t('allGens')} · ${top}` : v}</b>
        <button className="step" disabled={all} onClick={() => onChange(v + 1 >= top ? ALL_GENS : v + 1)} aria-label={t('more')}><Icon name="plus" /></button>
      </span>
    </div>
  );
}

function FilterSheet({ side, up, down, maxUp, maxDown, onSide, onUp, onDown, onClose }: FilterProps & { onClose: () => void }) {
  const { t } = useLang();
  return (
    <div className="sheet-scrim" onClick={onClose}>
      <section className="bottom-sheet" onClick={(e) => e.stopPropagation()} aria-label={t('treeView')}>
        <div className="grab" />
        <div className="bottom-sheet-head">
          <h2>{t('treeView')}</h2>
          <button className="icon-btn big" onClick={onClose} aria-label={t('close')}><Icon name="close" /></button>
        </div>
        <div className="sheet-label">{t('side')}</div>
        <div className="segmented wide">
          {(['all', 'father', 'mother'] as Side[]).map((s) => (
            <button key={s} className={`seg${side === s ? ' on' : ''}`} onClick={() => onSide(s)}>
              {side === s && <Icon name="check" size={18} />}{t(SIDE_KEY[s])}
            </button>
          ))}
        </div>
        <Stepper label={t('generationsUp')} value={up} min={1} max={maxUp} onChange={onUp} />
        <Stepper label={t('generationsDown')} value={down} min={0} max={maxDown} onChange={onDown} />
        <button className="btn tonal block" disabled={up >= maxUp && down >= maxDown} onClick={() => { onUp(ALL_GENS); onDown(ALL_GENS); }}>
          {t('allGenerations')}
        </button>
        <button className="btn primary block" onClick={onClose}>{t('show')}</button>
      </section>
    </div>
  );
}

export interface NavItem {
  key: string;
  label: string;
  icon: string;
  active?: boolean;
  badge?: number;
  onClick: () => void;
}

/** Main navigation: a rail on the side of a computer screen, a bar at the bottom of a phone. */
export function NavBar({ items, variant, fab }: { items: NavItem[]; variant: 'rail' | 'bar'; fab?: { label: string; onClick: () => void } }) {
  return (
    <nav className={`nav-${variant}`} aria-label="Navigation">
      {fab && variant === 'rail' && (
        <button className="fab" onClick={fab.onClick} aria-label={fab.label} title={fab.label}><Icon name="userPlus" /></button>
      )}
      {items.map((i) => (
        <button key={i.key} className={`nav-item${i.active ? ' on' : ''}`} onClick={i.onClick} aria-current={i.active ? 'page' : undefined}>
          <span className="nav-pill">
            <Icon name={i.icon} filled={i.active} />
            {i.badge ? <span className="nav-badge">{i.badge}</span> : null}
          </span>
          <span className="nav-label">{i.label}</span>
        </button>
      ))}
    </nav>
  );
}
