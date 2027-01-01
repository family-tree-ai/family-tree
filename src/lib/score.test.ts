import { describe, it, expect } from 'vitest';
import { KIND_POINTS, scoreParts, scoreOf, bandOf, bandOfFinding } from './score';
import type { Finding } from '../types';

const makeFinding = (overrides: Partial<Finding> = {}): Finding => ({
  id: 'f1',
  personId: 'p1',
  type: 'field',
  field: 'birth.date',
  value: '1920-05-14',
  confidence: 'medium',
  ...overrides,
});

describe('score', () => {
  it('uses legacy confidence mapping when evidence is absent', () => {
    expect(scoreOf(makeFinding({ confidence: 'high' }))).toBe(80);
    expect(scoreOf(makeFinding({ confidence: 'medium' }))).toBe(60);
    expect(scoreOf(makeFinding({ confidence: 'low' }))).toBe(35);
    expect(scoreParts(makeFinding({ confidence: 'high' }))).toEqual([{ key: 'legacy', points: 80 }]);
  });

  it('computes structured evidence score with caps and checkedBy boost', () => {
    const finding = makeFinding({
      evidence: {
        kind: 'record',
        dates: true,
        place: true,
        relatives: 5, // capped at 2 * 5 = +10
        corroborated: 4, // capped at 2 * 8 = +16
        checkedBy: 'admin-1', // implies name (+12) and stated (+12)
      },
    });

    const parts = scoreParts(finding);
    expect(parts).toEqual([
      { key: 'kind_record', points: KIND_POINTS.record },
      { key: 'name', points: 12 },
      { key: 'dates', points: 10 },
      { key: 'place', points: 5 },
      { key: 'relatives', points: 10 },
      { key: 'stated', points: 12 },
      { key: 'corroborated', points: 16 },
    ]);
    // 45 + 12 + 10 + 5 + 10 + 12 + 16 = 110 -> clamped to 98
    expect(scoreOf(finding)).toBe(98);
    expect(bandOfFinding(finding)).toBe('high');
  });

  it('applies penalties and clamps minimum score to 3', () => {
    const weak = makeFinding({
      evidence: {
        kind: 'inference',
        unclear: true,
        conflicts: true,
      },
    });
    // 5 - 15 - 15 = -25 -> clamped to 3
    expect(scoreOf(weak)).toBe(3);
    expect(bandOfFinding(weak)).toBe('low');
  });

  it('maps scores to confidence bands at boundaries', () => {
    expect(bandOf(80)).toBe('high');
    expect(bandOf(79)).toBe('medium');
    expect(bandOf(55)).toBe('medium');
    expect(bandOf(54)).toBe('low');
  });
});
