import type { FamilyData, Person } from '../types';
import type { Relation } from './relation';

/**
 * Upcoming family events for the bell: birthdays of living people, memorial days (by the Hebrew
 * calendar by default, as is customary), wedding anniversaries of couples who are both alive and not
 * divorced, and birthdays of people who died: every year from the great-grandparents' generation down
 * (all generations below included), older ones only in round years. Only full dates (day and month)
 * count. Everything is worked out in the browser from the tree; nothing is stored.
 */

export type EventKind = 'birth' | 'memorial' | 'wedding';

export interface FamilyEvent {
  /** stable per occurrence, used to remember which events were already seen */
  key: string;
  kind: EventKind;
  /** the person (or both partners, for a wedding) */
  personIds: string[];
  date: Date;
  /** 0 = today */
  days: number;
  /** age / years since */
  n: number;
  dead: boolean;
  round: boolean;
}

export interface EventPrefs {
  birth: boolean;
  memorial: boolean;
  wedding: boolean;
  /** birthdays of people who died (every year down from DEAD_EVERY_YEAR_UP, round years above it) */
  deadRound: boolean;
  memCal: 'hebrew' | 'greg';
  range: 7 | 30 | 90;
  who: 'all' | 'close';
}

export const DEFAULT_EVENT_PREFS: EventPrefs = { birth: true, memorial: true, wedding: true, deadRound: true, memCal: 'hebrew', range: 30, who: 'all' };

/** generations above the viewer whose late members still get a birthday every year (3 = great-grandparents) */
export const DEAD_EVERY_YEAR_UP = 3;

const DAY = 86400000;
/** midnight UTC of the local calendar day, so day differences are whole numbers */
const dayOf = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());

/** "1950-04-23" with no "about/before/after" → [year, month, day] */
function fullDate(ev?: { date?: string; qualifier?: string }): [number, number, number] | undefined {
  const m = ev?.date?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m || ev?.qualifier) return undefined;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** the next time this month/day comes round, from today (29 February falls on the 28th in other years) */
function nextGregorian(month: number, day: number, today: number): Date {
  const y = new Date(today).getUTCFullYear();
  for (const year of [y, y + 1]) {
    const leap = new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1;
    const d = Date.UTC(year, month - 1, month === 2 && day === 29 && !leap ? 28 : day);
    if (d >= today) return new Date(d);
  }
  return new Date(Date.UTC(y + 1, month - 1, day));
}

// ---- Hebrew calendar ----
const hebFmt = new Intl.DateTimeFormat('en-u-ca-hebrew', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
const hebCache = new Map<number, { day: number; month: string; year: number }>();
function hebrewOf(utc: number) {
  let h = hebCache.get(utc);
  if (!h) {
    const parts = hebFmt.formatToParts(new Date(utc));
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    h = { day: Number(get('day')), month: get('month'), year: Number(get('year')) };
    hebCache.set(utc, h);
  }
  return h;
}
/** the months a memorial day can fall in this year: Adar ↔ Adar I in a leap year, Adar I/II → Adar otherwise */
const monthsFor = (m: string) => (m === 'Adar' ? ['Adar', 'Adar I'] : m === 'Adar I' || m === 'Adar II' ? [m, 'Adar'] : [m]);

/** The next date (within `range` days) with the same Hebrew day and month; a 30th missing this year falls on the 29th. */
function nextHebrew(death: number, today: number, range: number): { date: Date; years: number } | undefined {
  const d = hebrewOf(death);
  const months = monthsFor(d.month);
  for (const wanted of d.day === 30 ? [30, 29] : [d.day]) {
    for (let i = 0; i <= range; i++) {
      const utc = today + i * DAY;
      const h = hebrewOf(utc);
      if (h.day !== wanted || !months.includes(h.month)) continue;
      // a 30th that exists this year must not be matched by the 29th fallback
      if (wanted === 29 && d.day === 30 && hebrewOf(utc + DAY).day === 30) continue;
      return { date: new Date(utc), years: h.year - d.year };
    }
  }
  return undefined;
}

/** Family close enough for the "close family" setting: up to great-grandparents, cousins, and their partners. */
export function isClose(rel: Relation | undefined): boolean {
  if (!rel) return false;
  const k = rel.kind;
  if (k.k === 'blood') return k.a <= 3 && k.b <= 3;
  if (k.k === 'ofPartner' || k.k === 'partnerOf') return k.inner.a <= 2 && k.inner.b <= 2;
  return true;
}

/** How many generations above the viewer (negative = below); undefined when not related. */
export function generationOf(rel: Relation | undefined): number | undefined {
  if (!rel) return undefined;
  const k = rel.kind;
  switch (k.k) {
    case 'blood': return k.a - k.b;
    case 'ofPartner': case 'partnerOf': return k.inner.a - k.inner.b;
    case 'parentInLaw': case 'stepParent': case 'auntUncleByMarriage': return 1;
    case 'childInLaw': case 'stepChild': return -1;
    default: return 0;
  }
}

export function upcomingEvents(data: FamilyData, prefs: EventPrefs, opts: { now?: Date; include?: (p: Person) => boolean; generation?: (p: Person) => number | undefined } = {}): FamilyEvent[] {
  const today = dayOf(opts.now ?? new Date());
  const last = today + prefs.range * DAY;
  const out: FamilyEvent[] = [];
  const add = (kind: EventKind, personIds: string[], date: Date, n: number, dead: boolean, round: boolean) => {
    const t = date.getTime();
    if (t < today || t > last || n <= 0) return;
    out.push({ key: `${kind}:${personIds.join('+')}:${date.toISOString().slice(0, 10)}`, kind, personIds, date, days: Math.round((t - today) / DAY), n, dead, round });
  };
  const ok = (p?: Person) => Boolean(p) && (!opts.include || opts.include(p!));

  for (const p of Object.values(data.people)) {
    if (!ok(p)) continue;
    const born = fullDate(p.birth);
    if (born && (prefs.birth || prefs.deadRound)) {
      const next = nextGregorian(born[1], born[2], today);
      const n = next.getUTCFullYear() - born[0];
      if (!p.deceased && prefs.birth) add('birth', [p.id], next, n, false, n % 10 === 0);
      else if (p.deceased && prefs.deadRound) {
        const g = opts.generation?.(p);
        if ((g !== undefined && g <= DEAD_EVERY_YEAR_UP) || n % 10 === 0) add('birth', [p.id], next, n, true, n % 10 === 0);
      }
    }
    const died = fullDate(p.death);
    if (p.deceased && died && prefs.memorial) {
      if (prefs.memCal === 'hebrew') {
        const h = nextHebrew(Date.UTC(died[0], died[1] - 1, died[2]), today, prefs.range);
        if (h) add('memorial', [p.id], h.date, h.years, true, h.years % 10 === 0);
      } else {
        const next = nextGregorian(died[1], died[2], today);
        const n = next.getUTCFullYear() - died[0];
        add('memorial', [p.id], next, n, true, n % 10 === 0);
      }
    }
  }
  if (prefs.wedding) {
    for (const u of Object.values(data.unions)) {
      const married = fullDate(u.marriage);
      if (!married || u.divorced || u.partners.length !== 2) continue;
      const [a, b] = u.partners.map((id) => data.people[id]);
      if (!ok(a) || !ok(b) || a.deceased || b.deceased) continue;
      const next = nextGregorian(married[1], married[2], today);
      const n = next.getUTCFullYear() - married[0];
      add('wedding', [a.id, b.id], next, n, false, n % 10 === 0 || n === 25);
    }
  }
  return out.sort((x, y) => x.days - y.days || x.kind.localeCompare(y.kind));
}
