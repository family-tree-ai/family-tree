import { describe, it, expect } from 'vitest';
import { buildUnifiedResearchJob, filterResearchTargets } from './researchEngine';
import type { FamilyData } from '../types';

function makeMixedFamily(): FamilyData {
  return {
    people: {
      gp: {
        id: 'gp',
        firstName: 'Arthur',
        lastName: 'Rivermont',
        sex: 'M',
        deceased: true,
        birth: { date: '1924-03-14', place: 'Vienna, Austria' },
        death: { date: '2001-11-02', place: 'Haifa, Israel' },
      },
      dad: {
        id: 'dad',
        firstName: 'Daniel',
        lastName: 'Rivermont',
        sex: 'M',
        deceased: false,
        birth: { date: '1954-09-08', place: 'Tel Aviv, Israel' },
        bio: 'Private living bio that must NEVER leave the tree',
      },
      child: {
        id: 'child',
        firstName: 'Maya',
        lastName: 'Rivermont',
        sex: 'F',
        deceased: false,
        birth: { date: '1989-10-12', place: 'Tel Aviv, Israel' },
      },
    },
    unions: {
      u1: { id: 'u1', partners: ['gp'], children: ['dad'], kind: 'married' },
      u2: { id: 'u2', partners: ['dad'], children: ['child'], kind: 'married' },
    },
  };
}

describe('researchEngine living-people privacy filter & unified job builder', () => {
  it('strictly excludes all living individuals from whole-tree research targets', () => {
    const data = makeMixedFamily();
    const { targets, excludedLivingCount } = filterResearchTargets(data, 'tree');

    expect(excludedLivingCount).toBe(2);
    expect(targets).toHaveLength(1);
    expect(targets[0].id).toBe('gp');
    expect(targets[0].birthDate).toBe('1924-03-14');
    // Related names include only name strings, never living bios or birth dates
    expect(JSON.stringify(targets)).not.toContain('Private living bio');
    expect(JSON.stringify(targets)).not.toContain('1954-09-08');
  });

  it('returns 0 targets when single-person scope points to a living individual', () => {
    const data = makeMixedFamily();
    const job = buildUnifiedResearchJob({
      data,
      treeId: '00000000-0000-0000-0000-000000000001',
      provider: 'anthropic',
      scope: 'person',
      anchorId: 'dad',
    });

    expect(job.targets).toHaveLength(0);
    expect(job.excludedLivingCount).toBe(1);
  });

  it('includes deceased ancestors in branch scope for a living anchor while excluding the living anchor', () => {
    const data = makeMixedFamily();
    const job = buildUnifiedResearchJob({
      data,
      treeId: '00000000-0000-0000-0000-000000000001',
      provider: 'openai',
      scope: 'branch',
      anchorId: 'child',
    });

    expect(job.provider).toBe('openai');
    expect(job.targets.map((t) => t.id)).toEqual(['gp']);
    expect(job.excludedLivingCount).toBe(2);
  });
});
