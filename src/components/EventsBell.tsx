import { useEffect, useMemo, useRef, useState } from 'react';
import type { FamilyData, Person } from '../types';
import type { Relation } from '../lib/relation';
import { DEFAULT_EVENT_PREFS, generationOf, isClose, upcomingEvents, type EventPrefs, type FamilyEvent } from '../lib/events';
import { displayName, hebrewDayMonth, isRtl, relationLabel, type MsgKey } from '../lib/i18n';
import { useLang } from '../lib/LangContext';
import { recall, remember } from '../lib/urlState';
import { Icon } from './Icons';
import { Avatar } from './Avatar';

/* "Upcoming events": the bell in the top bar, its panel (a dropdown on a computer, full screen on a phone),
   and the "today" strip over the tree. */

type Relations = { get: (id: string) => Relation | undefined };
export type FamilyEvents = ReturnType<typeof useFamilyEvents>;

interface Props {
  data: FamilyData;
  relations?: Relations;
  /** from useFamilyEvents, called once in App so the bell and the today strip share the settings */
  ev: FamilyEvents;
  mobile: boolean;
  onOpen: (personId: string) => void;
}

const LOCALE = {
  en: 'en-GB',
  he: 'he-IL',
  fr: 'fr-FR',
  es: 'es-ES',
  pt: 'pt-BR',
  de: 'de-DE',
  ru: 'ru-RU',
  ar: 'ar-EG',
  ja: 'ja-JP',
  zh: 'zh-CN',
} as const;
const todayKey = () => new Date().toISOString().slice(0, 10);

/** The events with the viewer's settings, shared by the bell and the today strip. */
export function useFamilyEvents(data: FamilyData, relations: Relations | undefined) {
  const [prefs, setPrefsState] = useState<EventPrefs>(() => ({ ...DEFAULT_EVENT_PREFS, ...recall<EventPrefs>('events') }));
  const setPrefs = (p: EventPrefs) => { setPrefsState(p); remember('events', p); };
  const day = todayKey();
  const events = useMemo(() => upcomingEvents(data, prefs, {
    include: prefs.who === 'close' && relations ? (p: Person) => isClose(relations.get(p.id)) : undefined,
    generation: relations ? (p: Person) => generationOf(relations.get(p.id)) : undefined,
  }), [data, prefs, relations, day]); // eslint-disable-line react-hooks/exhaustive-deps
  return { events, prefs, setPrefs };
}

function useEventText() {
  const { lang, t } = useLang();
  const wd = useMemo(() => new Intl.DateTimeFormat(LOCALE[lang], { weekday: 'short', timeZone: 'UTC' }), [lang]);
  const when = (e: FamilyEvent) => (e.days === 0 ? t('evToday') : e.days === 1 ? t('evTomorrow') : e.days === 2 && lang === 'he' ? t('evDayAfter') : t('evInDays', { n: String(e.days) }));
  const dates = (e: FamilyEvent, memCal: EventPrefs['memCal']) => {
    const g = `${wd.format(e.date)} ${e.date.getUTCDate()}.${e.date.getUTCMonth() + 1}`;
    const h = lang === 'he' ? hebrewDayMonth(e.date) : '';
    if (!h) return g;
    return e.kind === 'memorial' && memCal === 'hebrew' ? `${h} · ${g}` : `${g} · ${h}`;
  };
  const what = (e: FamilyEvent, p: Person | undefined, memCal: EventPrefs['memCal']) => {
    const f = p?.sex === 'F';
    const n = { n: String(e.n) };
    if (e.kind === 'wedding') return t('evWedding', n);
    if (e.kind === 'birth') return e.dead ? t(f ? 'evBornYearsF' : 'evBornYearsM', n) : t('evBirthday', n);
    return t(f ? 'evMemorialF' : 'evMemorialM', n) + (memCal === 'hebrew' ? ` · ${t('evEveBefore')}` : '');
  };
  return { when, dates, what };
}

/** The strip over the tree when something happens today; hidden until tomorrow with ×. */
export function TodayStrip({ data, relations, ev, onOpen }: Omit<Props, 'mobile'>) {
  const { lang, t } = useLang();
  const { events, prefs } = ev;
  const { what } = useEventText();
  const [hidden, setHidden] = useState(() => recall<{ day: string }>('eventsTodayHidden').day === todayKey());
  const today = events.filter((e) => e.days === 0);
  if (hidden || !today.length) return null;
  return (
    <div className="today-strip" role="status">
      <Icon name="cake" size={20} />
      <span className="today-items">
        <b>{t('evToday')}</b>
        {today.map((e) => {
          const p = data.people[e.personIds[0]];
          const names = e.personIds.map((id) => data.people[id]).filter(Boolean).map((x) => displayName(x, lang)).join(' + ');
          const rel = e.personIds.length === 1 ? relationLabel(relations?.get(e.personIds[0]), lang) : '';
          return (
            <span key={e.key} className="today-item">
              {' · '}{what(e, p, prefs.memCal)} – {names}{rel ? ` (${rel})` : ''}{' '}
              <button className="link-btn" onClick={() => onOpen(e.personIds[0])}>{t('evOpen')}</button>
            </span>
          );
        })}
      </span>
      <button className="icon-btn" onClick={() => { setHidden(true); remember('eventsTodayHidden', { day: todayKey() }); }} aria-label={t('evHideToday')} title={t('evHideToday')}>
        <Icon name="close" size={18} />
      </button>
    </div>
  );
}

const KIND_ICON = { birth: 'cake', memorial: 'local_florist', wedding: 'favorite' } as const;

export function EventsBell({ data, relations, ev, mobile, onOpen }: Props) {
  const { lang, t } = useLang();
  const { events, prefs, setPrefs } = ev;
  const { when, dates, what } = useEventText();
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState(false);
  const [filter, setFilter] = useState<'all' | FamilyEvent['kind']>('all');
  const [seen, setSeen] = useState<string[]>(() => recall<{ keys: string[] }>('eventsSeen').keys ?? []);
  const box = useRef<HTMLDivElement>(null);

  // the number on the bell: events in the coming week not seen yet
  const fresh = events.filter((e) => e.days <= 7 && !seen.includes(e.key));
  const openPanel = (v: boolean) => {
    setOpen(v);
    setSettings(false);
    if (v && fresh.length) {
      const keys = [...new Set([...seen, ...events.filter((e) => e.days <= 7).map((e) => e.key)])].slice(-200);
      setSeen(keys);
      remember('eventsSeen', { keys });
    }
  };
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const onDown = (e: MouseEvent) => { if (!mobile && box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown); };
  }, [open, mobile]);

  const shown = events.filter((e) => filter === 'all' || e.kind === filter);
  const groups: [MsgKey, (e: FamilyEvent) => boolean][] = [
    ['evToday', (e) => e.days === 0], ['evGroupWeek', (e) => e.days > 0 && e.days <= 7],
    ['evGroupMonth', (e) => e.days > 7 && e.days <= 31], ['evGroupLater', (e) => e.days > 31],
  ];
  const pick = (id: string) => { setOpen(false); onOpen(id); };

  const row = (e: FamilyEvent) => {
    const people = e.personIds.map((id) => data.people[id]).filter(Boolean);
    const p = people[0];
    if (!p) return null;
    const name = people.map((x) => displayName(x, lang)).join(lang === 'he' ? ' ו' : ' & ');
    const rel = people.length === 1 ? relationLabel(relations?.get(p.id), lang) : '';
    return (
      <button key={e.key} className={`ev-row ev-${e.kind}`} onClick={() => pick(p.id)}>
        <span className={`ev-av${e.dead ? ' dead' : ''}`}>
          <Avatar person={p} size={40} />
          <span className="ev-kind"><Icon name={KIND_ICON[e.kind]} size={13} filled /></span>
        </span>
        <span className="ev-text">
          <b>{name}{rel && <span className="ev-rel">{rel}</span>}</b>
          <span>{what(e, p, prefs.memCal)}{e.round && e.kind !== 'memorial' && <span className="ev-round">{t('evRound')}</span>}</span>
        </span>
        <span className="ev-when">
          <b className={e.days === 0 ? 'now' : ''}>{when(e)}</b>
          <span>{dates(e, prefs.memCal)}</span>
        </span>
      </button>
    );
  };

  const toggle = (k: 'birth' | 'memorial' | 'wedding' | 'deadRound', label: MsgKey, hint: MsgKey) => (
    <label className="ev-set-row">
      <span>{t(label)}<small>{t(hint)}</small></span>
      <input type="checkbox" role="switch" className="switch" checked={prefs[k]} onChange={(e) => setPrefs({ ...prefs, [k]: e.target.checked })} />
    </label>
  );
  const seg = <K extends 'memCal' | 'who' | 'range'>(k: K, opts: [EventPrefs[K], MsgKey][]) => (
    <div className="ev-seg">
      {opts.map(([v, label]) => (
        <button key={String(v)} className={prefs[k] === v ? 'on' : ''} aria-pressed={prefs[k] === v} onClick={() => setPrefs({ ...prefs, [k]: v })}>{t(label)}</button>
      ))}
    </div>
  );

  const body = settings ? (
    <div className="ev-settings">
      {toggle('birth', 'evBirthdays', 'evBirthHint')}
      {toggle('memorial', 'evMemorials', 'evMemHint')}
      {toggle('wedding', 'evWeddings', 'evWedHint')}
      {toggle('deadRound', 'evDeadBirth', 'evDeadBirthHint')}
      <div className="ev-set-label">{t('evMemCal')}</div>
      {seg('memCal', [['hebrew', 'evHebrewCal'], ['greg', 'evGregCal']])}
      <div className="ev-set-label">{t('evWho')}</div>
      {seg('who', [['all', 'evWhoAll'], ['close', 'evWhoClose']])}
      <div className="ev-set-label">{t('evRange')}</div>
      {seg('range', [[7, 'evWeek'], [30, 'evMonth'], [90, 'ev3Months']])}
    </div>
  ) : (
    <>
      <div className="ev-chips">
        {(['all', 'birth', 'memorial', 'wedding'] as const).map((k) => (
          <button key={k} className={`chip${filter === k ? ' on' : ''}`} aria-pressed={filter === k} onClick={() => setFilter(k)}>
            {t(k === 'all' ? 'evAll' : k === 'birth' ? 'evBirthdays' : k === 'memorial' ? 'evMemorials' : 'evWeddings')}
          </button>
        ))}
      </div>
      {shown.length === 0 ? <p className="ev-empty">{t('evNone')}</p> : groups.map(([label, test]) => {
        const g = shown.filter(test);
        return g.length ? <div key={label}><div className="ev-group">{t(label)}</div>{g.map(row)}</div> : null;
      })}
      <div className="ev-foot">
        <span>{t(prefs.range === 7 ? 'evRangeWeek' : prefs.range === 30 ? 'evRange30' : 'evRange90')}</span>
        <button className="link-btn" onClick={() => setSettings(true)}>{t('evSettings')}</button>
      </div>
    </>
  );

  return (
    <div className="ev-wrap" ref={box}>
      <button className={`icon-btn ev-bell${open ? ' on' : ''}`} onClick={() => openPanel(!open)} aria-expanded={open} aria-label={t('evTitle')} title={t('evTitle')}>
        <Icon name="notifications" />
        {fresh.length > 0 && <span className="ev-badge">{fresh.length}</span>}
      </button>
      {open && (
        <div className={`ev-panel${mobile ? ' full' : ''}`} role="dialog" aria-label={t('evTitle')}>
          <div className="ev-head">
            {(mobile || settings) && (
              <button className="icon-btn" onClick={() => (settings ? setSettings(false) : setOpen(false))} aria-label={t('close')}>
                <Icon name={isRtl(lang) ? 'arrowForward' : 'arrowBack'} />
              </button>
            )}
            <h2>{t(settings ? 'evWhat' : 'evTitle')}</h2>
            {!settings && <button className="icon-btn" onClick={() => setSettings(true)} aria-label={t('evSettings')} title={t('evSettings')}><Icon name="settings" size={20} /></button>}
          </div>
          <div className="ev-body">{body}</div>
        </div>
      )}
    </div>
  );
}
