import { describe, expect, it } from 'vitest';
import type { FamilyData } from '../types';
import type { LinkedTreeBranch } from './supabase';
import { FamilyGraph } from './graph';
import { RelationFinder } from './relation';
import { isConnectedPersonId, mergeLinkedBranches, remoteNodeId } from './connectedTrees';

const localTree: FamilyData = {
  people: {
    me: { id: 'me', firstName: 'Noa', lastName: 'Levi', sex: 'F', deceased: false },
    dad: { id: 'dad', firstName: 'Dan', lastName: 'Levi', sex: 'M', deceased: false },
    grandpa: { id: 'grandpa', firstName: 'Chaim', lastName: 'Levi', sex: 'M', deceased: true, birth: { date: '1895' }, death: { date: '1972' } },
  },
  unions: {
    u1: { id: 'u1', partners: ['dad'], children: ['me'], kind: 'married' },
    u2: { id: 'u2', partners: ['grandpa'], children: ['dad'], kind: 'married' },
  },
};

const remoteBranch: LinkedTreeBranch = {
  connection_id: 'conn-1',
  local_person_id: 'grandpa',
  remote_tree_id: 'tree-2',
  remote_tree_name: 'Cousin Branch Tree',
  remote_person_id: 'r_grandpa',
  people: {
    r_grandpa: { id: 'r_grandpa', firstName: 'Chaim', lastName: 'Levi', sex: 'M', deceased: true },
    r_uncle: {
      id: 'r_uncle',
      firstName: 'Moshe',
      lastName: 'Levi',
      sex: 'M',
      deceased: true,
      documents: [
        { id: 'd1', url: 'https://example.com/ok.jpg', name: 'ok.jpg', kind: 'image' },
        { id: 'd2', url: 'https://example.com/src.pdf', name: 'src.pdf', kind: 'pdf', fromSource: true },
      ],
    },
    r_living_cousin: { id: 'r_living_cousin', firstName: 'Secret', lastName: 'Living', sex: 'F', deceased: false },
  },
  unions: {
    ru1: { id: 'ru1', partners: ['r_grandpa'], children: ['r_uncle'], kind: 'married' },
    ru2: { id: 'ru2', partners: ['r_uncle'], children: ['r_living_cousin'], kind: 'married' },
  },
};

describe('connectedTrees', () => {
  it('merges deceased remote branches onto the shared ancestor and strips living people & fromSource docs', () => {
    const merged = mergeLinkedBranches(localTree, [remoteBranch]);
    const mergedUncleId = remoteNodeId('conn-1', 'r_uncle');
    const mergedLivingId = remoteNodeId('conn-1', 'r_living_cousin');

    expect(merged.bridgePersonIds.has('grandpa')).toBe(true);
    expect(merged.data.people[mergedUncleId]).toBeDefined();
    expect(merged.data.people[mergedUncleId].documents?.length).toBe(1);
    expect(merged.data.people[mergedUncleId].documents?.[0].id).toBe('d1');
    // Living remote person must NEVER be merged
    expect(merged.data.people[mergedLivingId]).toBeUndefined();
    expect(isConnectedPersonId(mergedUncleId)).toBe(true);
    expect(merged.connectedMeta[mergedUncleId]?.treeName).toBe('Cousin Branch Tree');
  });

  it('computes cross-tree kinship path and relationship chain across the shared deceased ancestor', () => {
    const merged = mergeLinkedBranches(localTree, [remoteBranch]);
    const graph = new FamilyGraph(merged.data);
    const relations = new RelationFinder(graph, 'me');
    const mergedUncleId = remoteNodeId('conn-1', 'r_uncle');

    const chain = graph.chain('me', mergedUncleId);
    expect(chain).toEqual(['me', 'dad', 'grandpa', mergedUncleId]);

    const rel = relations.get(mergedUncleId);
    expect(rel).toBeDefined();
    expect(rel?.kind.k).toBe('blood');
  });

  it('returns original tree cleanly when disconnected (empty branches)', () => {
    const merged = mergeLinkedBranches(localTree, []);
    expect(Object.keys(merged.data.people)).toEqual(['me', 'dad', 'grandpa']);
    expect(merged.bridgePersonIds.size).toBe(0);
  });
});
