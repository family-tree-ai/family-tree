import { describe, it, expect } from 'vitest';
import { diffData, isEmptyChange, changedKeys, applyChange } from './diff';
import type { FamilyData, Person, Union } from '../types';

const makePerson = (id: string, overrides: Partial<Person> = {}): Person => ({
  id,
  firstName: 'Alex',
  lastName: 'Rivermont',
  sex: 'M',
  deceased: false,
  ...overrides,
});

const makeUnion = (id: string, overrides: Partial<Union> = {}): Union => ({
  id,
  partners: ['p1', 'p2'],
  children: ['c1'],
  kind: 'married',
  ...overrides,
});

describe('diff', () => {
  it('detects empty and non-empty diffs across people and unions', () => {
    const base: FamilyData = {
      people: { p1: makePerson('p1') },
      unions: { u1: makeUnion('u1') },
    };

    expect(isEmptyChange(diffData(base, structuredClone(base)))).toBe(true);

    const modified: FamilyData = {
      people: {
        p1: makePerson('p1', { firstName: 'Alexander' }),
        p2: makePerson('p2', { firstName: 'Sam', sex: 'F' }),
      },
      unions: {},
    };

    const change = diffData(base, modified);
    expect(isEmptyChange(change)).toBe(false);
    expect(Object.keys(change.people)).toEqual(['p1', 'p2']);
    expect(change.people.p2.before).toBeNull();
    expect(change.unions.u1.after).toBeNull();
  });

  it('lists changed top-level keys excluding id', () => {
    const a = makePerson('p1', { firstName: 'Alex', bio: 'Old bio' });
    const b = makePerson('p1', { firstName: 'Alex', bio: 'New bio', nickname: 'Al' });
    expect(changedKeys(a, b)).toEqual(['bio', 'nickname']);
  });

  it('applies partial field updates without overwriting concurrent edits to other fields', () => {
    const original: FamilyData = {
      people: { p1: makePerson('p1', { bio: 'Initial', nickname: 'Al' }) },
      unions: {},
    };
    const suggested: FamilyData = {
      people: { p1: makePerson('p1', { bio: 'Updated bio', nickname: 'Al' }) },
      unions: {},
    };
    const change = diffData(original, suggested);

    // Meanwhile someone else edited nickname and added birth date
    const current: FamilyData = {
      people: { p1: makePerson('p1', { bio: 'Initial', nickname: 'Lex', birth: { date: '1985' } }) },
      unions: {},
    };

    const merged = applyChange(current, change);
    expect(merged.people.p1.bio).toBe('Updated bio');
    expect(merged.people.p1.nickname).toBe('Lex');
    expect(merged.people.p1.birth).toEqual({ date: '1985' });
  });

  it('replays array additions, removals, and in-place edits while preserving concurrent array items', () => {
    const original: FamilyData = {
      people: {
        p1: makePerson('p1', {
          documents: [
            { id: 'd1', url: 'https://example.test/1', name: 'doc1.jpg', kind: 'image', title: 'Old title' },
            { id: 'd2', url: 'https://example.test/2', name: 'doc2.jpg', kind: 'image' },
          ],
        }),
      },
      unions: { u1: makeUnion('u1', { children: ['c1', 'c2'] }) },
    };

    const suggested: FamilyData = {
      people: {
        p1: makePerson('p1', {
          documents: [
            { id: 'd1', url: 'https://example.test/1', name: 'doc1.jpg', kind: 'image', title: 'New title' },
            { id: 'd3', url: 'https://example.test/3', name: 'doc3.pdf', kind: 'pdf' },
          ],
        }),
      },
      unions: { u1: makeUnion('u1', { children: ['c1', 'c3'] }) },
    };

    const change = diffData(original, suggested);

    // Concurrent state added d4 and c4
    const current: FamilyData = {
      people: {
        p1: makePerson('p1', {
          documents: [
            ...(original.people.p1.documents ?? []),
            { id: 'd4', url: 'https://example.test/4', name: 'doc4.jpg', kind: 'image' },
          ],
        }),
      },
      unions: { u1: makeUnion('u1', { children: ['c1', 'c2', 'c4'] }) },
    };

    const merged = applyChange(current, change);
    const docIds = merged.people.p1.documents?.map((d) => d.id);
    expect(docIds).toEqual(['d1', 'd4', 'd3']);
    expect(merged.people.p1.documents?.find((d) => d.id === 'd1')?.title).toBe('New title');
    expect(merged.unions.u1.children).toEqual(['c1', 'c4', 'c3']);
  });
});
