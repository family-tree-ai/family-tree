import { describe, expect, it } from 'vitest';
import {
  blockingKeysForPerson,
  findCrossTreeCandidates,
  isEligibleForMatching,
  phoneticKey,
  scorePersonPair,
  transliterateToLatin,
  type MatchablePerson,
} from './connectionMatcher';

const basePerson = (overrides: Partial<MatchablePerson>): MatchablePerson => ({
  tree_id: 'tree-a',
  tree_name: 'Tree Alpha',
  person_id: 'p1',
  firstName: 'Chaim',
  lastName: 'Cohen',
  sex: 'M',
  deceased: true,
  birthDate: '1892',
  birthPlace: 'Safed, Galilee',
  deathDate: '1968',
  spouses: ['Miriam Cohen'],
  children: ['David Cohen', 'Sara Levi'],
  ...overrides,
});

describe('connectionMatcher', () => {
  it('strictly filters out living individuals', () => {
    const living = basePerson({ deceased: false });
    const deceased = basePerson({ tree_id: 'tree-b', person_id: 'p2', deceased: true });

    expect(isEligibleForMatching(living)).toBe(false);
    expect(blockingKeysForPerson(living)).toEqual([]);
    expect(scorePersonPair(living, deceased)).toBeNull();
    expect(findCrossTreeCandidates([living, deceased])).toEqual([]);
  });

  it('transliterates and phonetically matches across Latin, Hebrew, Arabic, and Cyrillic', () => {
    expect(transliterateToLatin('חַיִּים כֹּהֵן')).toBe('khyym khn');
    expect(phoneticKey('Chaim')).toBe(phoneticKey('Haim'));
    expect(phoneticKey('Cohen')).toBe(phoneticKey('Kohn'));
    expect(phoneticKey('Shmuel')).toBe(phoneticKey('Samuel'));
    expect(transliterateToLatin('Александр')).toBe('aleksandr');
    expect(phoneticKey('Александр')).toBe(phoneticKey('Alexander'));
    expect(transliterateToLatin('موسى')).toBe('mwsa');
  });

  it('scores high confidence for matching deceased ancestors across scripts', () => {
    const src = basePerson({
      tree_id: 'tree-a',
      firstName: 'Chaim',
      lastName: 'Cohen',
      firstNameHe: 'חיים',
      lastNameHe: 'כהן',
      birthDate: '1892-04-10',
      birthPlace: 'Safed',
      deathDate: '1968',
      spouses: ['Miriam Cohen'],
      children: ['David Cohen'],
    });
    const tgt = basePerson({
      tree_id: 'tree-b',
      tree_name: 'Tree Beta',
      person_id: 'b9',
      firstName: 'Haim',
      lastName: 'Kohn',
      firstNameHe: 'חיים',
      lastNameHe: 'כהן',
      birthDate: '1893',
      birthPlace: 'Safed, Palestine',
      deathDate: '1968',
      spouses: ['Miriam Kohn'],
      children: ['David Kohn'],
    });

    const match = scorePersonPair(src, tgt);
    expect(match).not.toBeNull();
    expect(match!.score).toBeGreaterThanOrEqual(80);
    expect(match!.needsAiVerification).toBe(false);
    expect(match!.reasons.some((r) => r.kind === 'match' && r.attribute === 'spouse')).toBe(true);
    expect(match!.reasons.some((r) => r.kind === 'match' && r.attribute === 'place')).toBe(true);
  });

  it('flags close calls (55-79%) for Claude Haiku Batch API verification', () => {
    const src = basePerson({
      tree_id: 'tree-a',
      firstName: 'Yosef',
      lastName: 'Mizrahi',
      birthDate: '1885',
      birthPlace: null,
      deathDate: null,
      spouses: [],
      children: [],
    });
    const tgt = basePerson({
      tree_id: 'tree-b',
      person_id: 'p2',
      firstName: 'Joseph',
      lastName: 'Mizrachi',
      birthDate: '1885',
      birthPlace: null,
      deathDate: null,
      spouses: [],
      children: [],
    });

    const match = scorePersonPair(src, tgt);
    expect(match).not.toBeNull();
    expect(match!.score).toBeGreaterThanOrEqual(55);
    expect(match!.score).toBeLessThan(80);
    expect(match!.needsAiVerification).toBe(true);
  });

  it('never matches people in the same tree or with incompatible sex', () => {
    const a = basePerson({ tree_id: 'tree-a', person_id: 'p1', sex: 'M' });
    const sameTree = basePerson({ tree_id: 'tree-a', person_id: 'p2', sex: 'M' });
    const diffSex = basePerson({ tree_id: 'tree-b', person_id: 'p3', sex: 'F' });

    expect(scorePersonPair(a, sameTree)).toBeNull();
    expect(scorePersonPair(a, diffSex)).toBeNull();
    expect(findCrossTreeCandidates([a, sameTree, diffSex])).toEqual([]);
  });
});
