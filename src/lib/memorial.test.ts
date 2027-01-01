import { describe, expect, it } from 'vitest';
import type { FamilyData } from '../types';
import { buildLocalMemorial, buildMemorialHash, buildMemorialUrl, parseMemorialHash } from './memorial';

const SYNTHETIC_FAMILY: FamilyData = {
  people: {
    'p-grandpa': {
      id: 'p-grandpa',
      firstName: 'Arthur',
      lastName: 'Rivermont',
      sex: 'M',
      deceased: true,
      birth: { date: '1901-03-14', place: 'Bristol' },
      death: { date: '1978-11-02', place: 'Oxford' },
      bio: 'Watchmaker and local historian.',
      documents: [
        { id: 'd-pub', kind: 'image', name: 'portrait.jpg', title: 'Workshop portrait', url: 'https://example.test/portrait.jpg' },
        { id: 'd-src', kind: 'file', name: 'src.jpg', title: 'Census page mentioning living grandchild', url: 'https://example.test/src.jpg', fromSource: true },
      ],
    },
    'p-grandma': {
      id: 'p-grandma',
      firstName: 'Clara',
      lastName: 'Rivermont',
      sex: 'F',
      deceased: true,
      birth: { date: '1905', place: 'Bath' },
      death: { date: '1984', place: 'Oxford' },
    },
    'p-living-parent': {
      id: 'p-living-parent',
      firstName: 'Elena',
      lastName: 'Rivermont',
      sex: 'F',
      deceased: false,
      birth: { date: '1945-06-10', place: 'Oxford' },
    },
    'p-deceased-child': {
      id: 'p-deceased-child',
      firstName: 'Thomas',
      lastName: 'Rivermont',
      sex: 'M',
      deceased: true,
      birth: { date: '1932', place: 'Oxford' },
      death: { date: '2010', place: 'London' },
    },
    'p-living-child': {
      id: 'p-living-child',
      firstName: 'Hannah',
      lastName: 'Rivermont',
      sex: 'F',
      deceased: false,
      birth: { date: '1950-01-01', place: 'Oxford' },
    },
  },
  unions: {
    'u-1': {
      id: 'u-1',
      kind: 'married',
      partners: ['p-grandpa', 'p-grandma'],
      children: ['p-deceased-child', 'p-living-child'],
    },
    'u-2': {
      id: 'u-2',
      kind: 'married',
      partners: ['p-living-parent'],
      children: ['p-grandpa'],
    },
  },
};

describe('Public memorial page parsing and deceased-only privacy filtering (Issue #30)', () => {
  it('parses and builds #memorial/<treeId>/<personId> hashes cleanly', () => {
    const hash = buildMemorialHash('00000000-0000-0000-0000-000000000001', 'I-100');
    expect(hash).toBe('#memorial/00000000-0000-0000-0000-000000000001/I-100');
    expect(parseMemorialHash(hash)).toEqual({
      treeId: '00000000-0000-0000-0000-000000000001',
      personId: 'I-100',
    });
    expect(parseMemorialHash('#p=I-100&view=tree')).toBeNull();
    expect(parseMemorialHash('#join/abc123')).toBeNull();
    expect(
      buildMemorialUrl('tree-1', 'p-1', 'https://family-tree-ai.github.io/family-tree/#p=x'),
    ).toBe('https://family-tree-ai.github.io/family-tree/#memorial/tree-1/p-1');
  });

  it('refuses to build a memorial page for any living individual', () => {
    const res = buildLocalMemorial(SYNTHETIC_FAMILY, 'p-living-child');
    expect(res).toEqual({ found: false });
  });

  it('strips fromSource documents and strictly excludes all living relatives', () => {
    const publishedIds = new Set(['p-grandpa', 'p-grandma']);
    const res = buildLocalMemorial(SYNTHETIC_FAMILY, 'p-grandpa', {
      treeName: 'Rivermont Family',
      tribute: 'Forever remembered.',
      publishedIds,
    });

    expect(res.found).toBe(true);
    expect(res.tribute).toBe('Forever remembered.');
    expect(res.person?.firstName).toBe('Arthur');
    expect(res.person?.documents?.map((d) => d.id)).toEqual(['d-pub']);

    // Living parent must NOT appear
    expect(res.deceasedParents).toEqual([]);

    // Deceased spouse appears with hasMemorial=true
    expect(res.deceasedSpouses?.map((r) => ({ id: r.id, hasMemorial: r.hasMemorial }))).toEqual([
      { id: 'p-grandma', hasMemorial: true },
    ]);

    // Only deceased child appears; living child is completely excluded
    expect(res.deceasedChildren?.map((r) => ({ id: r.id, hasMemorial: r.hasMemorial, birthYear: r.birthYear }))).toEqual([
      { id: 'p-deceased-child', hasMemorial: false, birthYear: '1932' },
    ]);
  });
});
