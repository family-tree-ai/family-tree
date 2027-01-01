import { describe, it, expect } from 'vitest';
import { FamilyGraph } from './graph';
import { RelationFinder } from './relation';
import type { FamilyData, Person, Union } from '../types';

const person = (id: string, sex: Person['sex']): Person => ({
  id,
  firstName: id,
  lastName: 'Test',
  sex,
  deceased: false,
});

const union = (id: string, partners: string[], children: string[], extra: Partial<Union> = {}): Union => ({
  id,
  partners,
  children,
  kind: 'married',
  ...extra,
});

function createGraph(): FamilyGraph {
  const data: FamilyData = {
    people: {
      gpM: person('gpM', 'M'),
      gpF: person('gpF', 'F'),
      dad: person('dad', 'M'),
      mom: person('mom', 'F'),
      stepDad: person('stepDad', 'M'),
      stepSib: person('stepSib', 'F'),
      uncle: person('uncle', 'M'),
      auntInLaw: person('auntInLaw', 'F'),
      cousin: person('cousin', 'F'),
      me: person('me', 'M'),
      sis: person('sis', 'F'),
      halfBro: person('halfBro', 'M'),
      spouse: person('spouse', 'F'),
      exPartner: person('exPartner', 'F'),
      inLawDad: person('inLawDad', 'M'),
      inLawSib: person('inLawSib', 'M'),
      child: person('child', 'F'),
      childSpouse: person('childSpouse', 'M'),
      unrelated: person('unrelated', 'U'),
    },
    unions: {
      uGP: union('uGP', ['gpM', 'gpF'], ['dad', 'uncle']),
      uUncle: union('uUncle', ['uncle', 'auntInLaw'], ['cousin']),
      uParents: union('uParents', ['dad', 'mom'], ['me', 'sis'], { divorced: true }),
      uMomStep: union('uMomStep', ['mom', 'stepDad'], ['halfBro'], { marriage: { date: '1995' } }),
      uStepDadPrev: union('uStepDadPrev', ['stepDad'], ['stepSib'], { divorced: true }),
      uMine: union('uMine', ['me', 'spouse'], ['child'], { marriage: { date: '2012' } }),
      uEx: union('uEx', ['me', 'exPartner'], [], { kind: 'partners', divorced: true }),
      uInLaw: union('uInLaw', ['inLawDad'], ['spouse', 'inLawSib']),
      uChild: union('uChild', ['child', 'childSpouse'], []),
    },
  };
  return new FamilyGraph(data);
}

describe('RelationFinder', () => {
  const finder = new RelationFinder(createGraph(), 'me');

  it('classifies self and partner statuses', () => {
    expect(finder.get('me')?.kind).toEqual({ k: 'self' });
    expect(finder.get('spouse')?.kind).toEqual({ k: 'partner', status: 'married' });
    expect(finder.get('exPartner')?.kind).toEqual({ k: 'partner', status: 'divorced' });
  });

  it('classifies direct blood relatives, siblings, half-siblings, and cousins', () => {
    const dadRel = finder.get('dad');
    expect(dadRel?.kind).toEqual({ k: 'blood', a: 1, b: 0 });
    expect(dadRel?.side).toBe('father');

    const gpRel = finder.get('gpM');
    expect(gpRel?.kind).toEqual({ k: 'blood', a: 2, b: 0 });
    expect(gpRel?.side).toBe('father');

    expect(finder.get('child')?.kind).toEqual({ k: 'blood', a: 0, b: 1 });

    const sisRel = finder.get('sis');
    expect(sisRel?.kind).toMatchObject({ k: 'blood', a: 1, b: 1, half: false, s1: 'F' });

    const halfRel = finder.get('halfBro');
    expect(halfRel?.kind).toMatchObject({ k: 'blood', a: 1, b: 1, half: true, s1: 'M' });
    expect(halfRel?.side).toBe('mother');

    const cousinRel = finder.get('cousin');
    expect(cousinRel?.kind).toMatchObject({ k: 'blood', a: 2, b: 2, half: false, s1: 'M', s2: 'F' });
  });

  it('classifies in-laws, step-relatives, and aunt/uncle by marriage', () => {
    expect(finder.get('inLawDad')?.kind).toEqual({ k: 'parentInLaw' });
    expect(finder.get('inLawSib')?.kind).toEqual({ k: 'siblingInLaw' });
    expect(finder.get('childSpouse')?.kind).toEqual({ k: 'childInLaw' });
    expect(finder.get('stepDad')?.kind).toEqual({ k: 'stepParent' });
    expect(finder.get('stepSib')?.kind).toEqual({ k: 'stepSibling' });
    expect(finder.get('auntInLaw')?.kind).toEqual({ k: 'auntUncleByMarriage' });
  });

  it('returns undefined for unrelated or unknown people', () => {
    expect(finder.get('unrelated')).toBeUndefined();
    expect(finder.get('doesNotExist')).toBeUndefined();
  });
});
