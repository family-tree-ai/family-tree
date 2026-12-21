import { describe, it, expect } from 'vitest';
import { mergeMultiModelProposals } from './proposalMerge';
import type { ResearchProposalEntry } from './supabase';

const runs = [
  { id: 'run-claude', provider: 'anthropic' },
  { id: 'run-openai', provider: 'openai' },
  { id: 'run-gemini', provider: 'gemini' },
];

const makeProp = (
  id: string,
  runId: string,
  personId: string,
  field: string,
  value: string,
  confidence: number,
): ResearchProposalEntry => ({
  id,
  run_id: runId,
  tree_id: '00000000-0000-0000-0000-000000000001',
  created_by: 'u1',
  person_id: personId,
  confidence_score: confidence,
  status: 'draft',
  suggestion_id: null,
  proposal: { summary: `${field}: ${value}`, field, value } as ResearchProposalEntry['proposal'],
  created_at: '2026-12-20T00:00:00Z',
});

describe('mergeMultiModelProposals', () => {
  it('merges agreeing proposals across models and boosts confidence score', () => {
    const proposals = [
      makeProp('p1', 'run-claude', 'p-seed-1', 'birth.date', '1924-03-14', 80),
      makeProp('p2', 'run-gemini', 'p-seed-1', 'birth.date', '1924-03-14', 76),
    ];

    const merged = mergeMultiModelProposals(proposals, runs);
    expect(merged).toHaveLength(1);
    expect(merged[0].agreement).toBe('agreed');
    expect(merged[0].providers).toEqual(['anthropic', 'gemini']);
    expect(merged[0].mergedScore).toBe(92); // 80 + 12
    expect(merged[0].items).toHaveLength(2);
  });

  it('preserves conflicting proposals side-by-side with conflict badge', () => {
    const proposals = [
      makeProp('p1', 'run-claude', 'p-seed-1', 'death.place', 'Haifa, Israel', 82),
      makeProp('p2', 'run-openai', 'p-seed-1', 'death.place', 'Tel Aviv, Israel', 74),
    ];

    const merged = mergeMultiModelProposals(proposals, runs);
    expect(merged).toHaveLength(1);
    expect(merged[0].agreement).toBe('conflict');
    expect(merged[0].providers).toEqual(['anthropic', 'openai']);
    expect(merged[0].items.map((x) => x.id)).toEqual(['p1', 'p2']);
  });

  it('caps boosted confidence at 98 even when 3 models agree', () => {
    const proposals = [
      makeProp('p1', 'run-claude', 'p-seed-2', 'burial.place', 'Haifa', 90),
      makeProp('p2', 'run-openai', 'p-seed-2', 'burial.place', 'Haifa', 88),
      makeProp('p3', 'run-gemini', 'p-seed-2', 'burial.place', 'Haifa', 85),
    ];

    const merged = mergeMultiModelProposals(proposals, runs);
    expect(merged[0].agreement).toBe('agreed');
    expect(merged[0].providers).toHaveLength(3);
    expect(merged[0].mergedScore).toBe(98);
  });
});
