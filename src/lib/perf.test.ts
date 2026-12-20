import { describe, it, expect } from 'vitest';
import { FamilyGraph } from './graph';
import { RelationFinder } from './relation';
import type { FamilyData, Person, Union } from '../types';

/** Build a synthetic multi-generation tree with `count` people for performance benchmarking. */
function buildSyntheticLargeTree(count: number): FamilyData {
  const people: Record<string, Person> = {};
  const unions: Record<string, Union> = {};

  for (let i = 0; i < count; i++) {
    const id = `p-${i}`;
    people[id] = {
      id,
      firstName: `Person${i}`,
      lastName: `Family${i % 25}`,
      sex: i % 2 === 0 ? 'M' : 'F',
      deceased: i < count / 2,
    };
  }

  // Pair up adults and attach children across generations
  let nextChild = 2;
  let uIdx = 0;
  for (let i = 0; i + 1 < count && nextChild < count; i += 2) {
    const children: string[] = [];
    for (let c = 0; c < 3 && nextChild < count; c++) {
      children.push(`p-${nextChild++}`);
    }
    const uid = `u-${uIdx++}`;
    unions[uid] = {
      id: uid,
      partners: [`p-${i}`, `p-${i + 1}`],
      children,
      kind: 'married',
    };
  }

  return { people, unions };
}

describe('large-tree performance (1,000 synthetic people)', () => {
  it('builds FamilyGraph, RelationFinder, chains, and depths well within interactive budget', () => {
    const data = buildSyntheticLargeTree(1000);

    const t0 = performance.now();
    const graph = new FamilyGraph(data);
    const relations = new RelationFinder(graph, 'p-500');
    const chain = graph.chain('p-0', 'p-999');
    const up = graph.depthUp('p-999');
    const down = graph.depthDown('p-0');
    const elapsedMs = performance.now() - t0;

    expect(Object.keys(graph.people)).toHaveLength(1000);
    expect(relations.get('p-0')).toBeDefined();
    expect(chain.length).toBeGreaterThan(2);
    expect(up).toBeGreaterThan(0);
    expect(down).toBeGreaterThan(0);
    // Must stay comfortably under 500ms even on slow CI runners
    expect(elapsedMs).toBeLessThan(500);
  });
});
