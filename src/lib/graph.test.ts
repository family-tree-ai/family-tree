import { describe, it, expect } from 'vitest';
import { FamilyGraph } from './graph';
import type { FamilyData, Person, Union } from '../types';

const makePerson = (id: string, firstName: string, lastName: string, sex: Person['sex'] = 'M'): Person => ({
  id,
  firstName,
  lastName,
  sex,
  deceased: false,
});

const makeUnion = (id: string, partners: string[], children: string[], extra: Partial<Union> = {}): Union => ({
  id,
  partners,
  children,
  kind: 'married',
  ...extra,
});

function buildSyntheticFamily(): FamilyData {
  // 3-generation synthetic family (Rivermont / Ashwood / Clearwater)
  const people: Record<string, Person> = {
    gpM: makePerson('gpM', 'Arthur', 'Rivermont', 'M'),
    gpF: makePerson('gpF', 'Clara', 'Ashwood', 'F'),
    dad: makePerson('dad', 'David', 'Rivermont', 'M'),
    aunt: makePerson('aunt', 'Nora', 'Rivermont', 'F'),
    mom: makePerson('mom', 'Elena', 'Clearwater', 'F'),
    momEx: makePerson('momEx', 'Owen', 'Briar', 'M'),
    me: makePerson('me', 'Alex', 'Rivermont', 'M'),
    sis: makePerson('sis', 'Maya', 'Rivermont', 'F'),
    halfSib: makePerson('halfSib', 'Liam', 'Briar', 'M'),
    spouse: makePerson('spouse', 'Jordan', 'Meadows', 'F'),
    child: makePerson('child', 'Robin', 'Rivermont', 'F'),
    cousin: makePerson('cousin', 'Sam', 'Rivermont', 'M'),
    outsider: makePerson('outsider', 'Casey', 'Stone', 'U'),
  };

  const unions: Record<string, Union> = {
    uGrand: makeUnion('uGrand', ['gpM', 'gpF'], ['dad', 'aunt'], { marriage: { date: '1950' } }),
    uMomEx: makeUnion('uMomEx', ['momEx', 'mom'], ['halfSib'], { divorced: true }),
    uParents: makeUnion('uParents', ['dad', 'mom'], ['me', 'sis'], { marriage: { date: '1980' } }),
    uAunt: makeUnion('uAunt', ['aunt'], ['cousin']),
    uMine: makeUnion('uMine', ['me', 'spouse'], ['child'], { marriage: { date: '2010' } }),
  };

  return { people, unions };
}

describe('FamilyGraph', () => {
  const graph = new FamilyGraph(buildSyntheticFamily());

  it('resolves parents, father, mother, partners, and children', () => {
    expect(graph.get('me')?.firstName).toBe('Alex');
    expect(graph.get(undefined)).toBeUndefined();

    expect(graph.parents('me').map((p) => p.id)).toEqual(['dad', 'mom']);
    expect(graph.father('me')?.id).toBe('dad');
    expect(graph.mother('me')?.id).toBe('mom');

    expect(graph.children('dad').map((p) => p.id)).toEqual(['me', 'sis']);
    expect(graph.partners('me').map((p) => p.id)).toEqual(['spouse']);
  });

  it('orders unions chronologically with undated divorced unions first', () => {
    const momUnions = graph.unionsOf('mom').map((u) => u.id);
    expect(momUnions).toEqual(['uMomEx', 'uParents']);
  });

  it('finds full siblings and half-siblings and distinguishes isFullSibling', () => {
    const sibIds = graph.siblings('me').map((p) => p.id);
    expect(sibIds).toContain('sis');
    expect(sibIds).toContain('halfSib');
    expect(sibIds).not.toContain('me');

    expect(graph.isFullSibling('me', 'sis')).toBe(true);
    expect(graph.isFullSibling('me', 'halfSib')).toBe(false);
  });

  it('computes depthUp, depthDown, ancestors, and branchSize', () => {
    expect(graph.depthUp('me')).toBe(2);
    expect(graph.depthUp('me', 'father')).toBe(2);
    expect(graph.depthUp('me', 'mother')).toBe(1);
    expect(graph.depthDown('gpM')).toBe(3);
    expect(graph.depthDown('child')).toBe(0);

    expect(graph.ancestors('me')).toEqual(new Set(['dad', 'mom', 'gpM', 'gpF']));
    // Below dad: me, spouse, child, sis (4 people; mom is dad's only non-divorced partner so not counted)
    expect(graph.branchSize('dad')).toBe(4);
    // Below me: child (1 person; spouse is own partner so not counted)
    expect(graph.branchSize('me')).toBe(1);
  });

  it('finds shortest chains and chainTops between relatives and returns [] for unrelated people', () => {
    const cousinChain = graph.chain('me', 'cousin');
    expect(cousinChain[0]).toBe('me');
    expect(cousinChain[cousinChain.length - 1]).toBe('cousin');
    expect(cousinChain).toHaveLength(5); // me -> dad -> gpM/gpF -> aunt -> cousin

    const tops = graph.chainTops(cousinChain);
    expect(tops.size).toBe(1);
    const [topId, mateId] = [...tops.entries()][0];
    expect(new Set([topId, mateId])).toEqual(new Set(['gpM', 'gpF']));

    expect(graph.chain('me', 'outsider')).toEqual([]);
    expect(graph.chain('me', 'missing')).toEqual([]);
  });
});
