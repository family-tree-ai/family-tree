import type { FamilyData, Person } from '../types';
import { FamilyGraph } from './graph';
import type { AiProvider } from './aiKeys';

export type ResearchScope = 'person' | 'branch' | 'tree';

export interface SanitizedResearchTarget {
  id: string;
  firstName: string;
  lastName: string;
  middleName?: string;
  marriedName?: string;
  sex: Person['sex'];
  birthDate?: string;
  birthPlace?: string;
  deathDate?: string;
  deathPlace?: string;
  /** Parent/partner/child names only (never private details of living relatives). */
  relatedNames: string[];
}

export interface UnifiedResearchJob {
  provider: AiProvider;
  scope: ResearchScope;
  treeId: string;
  targets: SanitizedResearchTarget[];
  excludedLivingCount: number;
}

/**
 * Collect candidate person IDs for the chosen research scope, then STRICTLY filter out
 * all living individuals (`!p.deceased`) so zero living-person private details ever leave the tree.
 */
export function filterResearchTargets(
  data: FamilyData,
  scope: ResearchScope,
  anchorId?: string,
): { targets: SanitizedResearchTarget[]; excludedLivingCount: number } {
  const graph = new FamilyGraph(data);
  const candidateIds = new Set<string>();

  if (scope === 'person' && anchorId && data.people[anchorId]) {
    candidateIds.add(anchorId);
  } else if (scope === 'branch' && anchorId && data.people[anchorId]) {
    candidateIds.add(anchorId);
    for (const anc of graph.ancestors(anchorId)) candidateIds.add(anc);
    // Also include direct descendants of anchor
    const stack = [anchorId];
    while (stack.length) {
      const cur = stack.pop()!;
      for (const ch of graph.children(cur)) {
        if (!candidateIds.has(ch.id)) {
          candidateIds.add(ch.id);
          stack.push(ch.id);
        }
      }
    }
  } else {
    for (const id of Object.keys(data.people)) candidateIds.add(id);
  }

  const targets: SanitizedResearchTarget[] = [];
  let excludedLivingCount = 0;

  for (const id of candidateIds) {
    const p = data.people[id];
    if (!p) continue;
    // IRON PRIVACY GUARDRAIL: never send living individuals to external AI research engines
    if (!p.deceased) {
      excludedLivingCount++;
      continue;
    }

    const relatedNames = [
      ...graph.parents(id),
      ...graph.partners(id),
      ...graph.children(id),
    ].map((rel) => `${rel.firstName} ${rel.lastName}`.trim()).filter(Boolean);

    targets.push({
      id: p.id,
      firstName: p.firstName,
      lastName: p.lastName,
      middleName: p.middleName,
      marriedName: p.marriedName,
      sex: p.sex,
      birthDate: p.birth?.date,
      birthPlace: p.birth?.place,
      deathDate: p.death?.date,
      deathPlace: p.death?.place,
      relatedNames,
    });
  }

  return { targets, excludedLivingCount };
}

/** Build a unified provider-agnostic research job payload (Claude or OpenAI). */
export function buildUnifiedResearchJob(input: {
  data: FamilyData;
  treeId: string;
  provider: AiProvider;
  scope: ResearchScope;
  anchorId?: string;
}): UnifiedResearchJob {
  const { targets, excludedLivingCount } = filterResearchTargets(input.data, input.scope, input.anchorId);
  return {
    provider: input.provider,
    scope: input.scope,
    treeId: input.treeId,
    targets,
    excludedLivingCount,
  };
}
