import type { Evidence, Finding } from '../types';

/**
 * How sure a finding is, as a percentage, worked out the same way for every finding:
 *
 *   start from the kind of source          record 45 · grave 42 · publication 30 · family 28 · tree 20 · inference 5
 *   + the source is really about this person: name +12 · dates +10 · place +5 · relatives +5 each (up to +10)
 *   + the proposed value is written in it   +12   (both checked automatically in a saved copy, or by an admin by hand)
 *   + other sources say the same            +8 each (up to +16)
 *   − hard to read / the source is unsure   −15
 *   − disagrees with the tree               −15
 *
 * The research scripts (notes.local/…/evidence.py) use the same numbers.
 * Never 100% (genealogy is never certain) and never 0. 80%+ = strong, 55–79% = worth checking, below 55% = weak.
 * Older findings without evidence keep a rough value from their old level (high 80, medium 60, low 35).
 */

export type ScorePart = { key: ScoreKey; points: number };
export type ScoreKey =
  | `kind_${Evidence['kind']}`
  | 'name' | 'dates' | 'place' | 'relatives' | 'stated' | 'corroborated' | 'unclear' | 'conflicts' | 'legacy';

export const KIND_POINTS: Record<Evidence['kind'], number> = {
  record: 45, grave: 42, publication: 30, family: 28, tree: 20, inference: 5,
};
const LEGACY: Record<Finding['confidence'], number> = { high: 80, medium: 60, low: 35 };

export function scoreParts(f: Finding): ScorePart[] {
  const e = f.evidence;
  if (!e) return [{ key: 'legacy', points: LEGACY[f.confidence] ?? 50 }];
  const parts: ScorePart[] = [{ key: `kind_${e.kind}`, points: KIND_POINTS[e.kind] ?? 10 }];
  // checked by hand in the source = it is about this person and says what is proposed
  if (e.name || e.checkedBy) parts.push({ key: 'name', points: 12 });
  if (e.dates) parts.push({ key: 'dates', points: 10 });
  if (e.place) parts.push({ key: 'place', points: 5 });
  if (e.relatives) parts.push({ key: 'relatives', points: Math.min(2, e.relatives) * 5 });
  if (e.stated || e.checkedBy) parts.push({ key: 'stated', points: 12 });
  if (e.corroborated) parts.push({ key: 'corroborated', points: Math.min(2, e.corroborated) * 8 });
  if (e.unclear) parts.push({ key: 'unclear', points: -15 });
  if (e.conflicts) parts.push({ key: 'conflicts', points: -15 });
  return parts;
}

export function scoreOf(f: Finding): number {
  const sum = scoreParts(f).reduce((s, p) => s + p.points, 0);
  return Math.max(3, Math.min(98, Math.round(sum)));
}

export type Band = 'high' | 'medium' | 'low';
export const bandOf = (score: number): Band => (score >= 80 ? 'high' : score >= 55 ? 'medium' : 'low');
export const bandOfFinding = (f: Finding): Band => bandOf(scoreOf(f));
