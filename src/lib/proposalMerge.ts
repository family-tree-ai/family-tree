import type { ResearchJobEntry, ResearchProposalEntry } from './supabase';

export type AgreementKind = 'single' | 'agreed' | 'conflict';

export interface MergedProposalGroup {
  key: string;
  agreement: AgreementKind;
  /** Distinct providers that produced matching (or conflicting) proposals. */
  providers: string[];
  /** Boosted confidence score when multiple models agree (capped at 98). */
  mergedScore: number;
  /** Primary proposal (highest confidence) for quick submission when agreed/single. */
  primary: ResearchProposalEntry;
  /** All underlying proposals (1 when single, 2+ when agreed or conflicting side-by-side). */
  items: ResearchProposalEntry[];
}

function norm(s: unknown): string {
  return String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function extractFieldAndValue(p: ResearchProposalEntry): { field: string; value: string } {
  const raw = p.proposal as Record<string, unknown>;
  const field = typeof raw.field === 'string' && raw.field.trim()
    ? norm(raw.field)
    : norm(raw.summary ?? p.id);
  const value = raw.value !== undefined ? norm(raw.value) : norm(raw.summary ?? '');
  return { field, value };
}

/**
 * Cross-check private research proposals across independent model runs by `(person_id, field, value)`.
 * - When 2+ distinct providers agree on `(person_id, field, value)`: merges them with boosted
 *   confidence (`min(98, maxScore + 12 * (providerCount - 1))`) and `agreement: 'agreed'`.
 * - When 2+ distinct providers propose DIFFERENT values for the same `(person_id, field)`:
 *   preserves all conflicting proposals side-by-side with `agreement: 'conflict'`.
 */
export function mergeMultiModelProposals(
  proposals: ResearchProposalEntry[],
  runs: Pick<ResearchJobEntry, 'id' | 'provider'>[],
): MergedProposalGroup[] {
  const providerByRun = new Map(runs.map((r) => [r.id, r.provider]));
  const providerOf = (p: ResearchProposalEntry) =>
    (p.run_id ? providerByRun.get(p.run_id) : undefined) ?? 'ai';

  // First group by (person_id, field)
  const bySlot = new Map<string, ResearchProposalEntry[]>();
  for (const p of proposals) {
    const { field } = extractFieldAndValue(p);
    const slotKey = `${p.person_id ?? 'tree'}::${field}`;
    const list = bySlot.get(slotKey) ?? [];
    list.push(p);
    bySlot.set(slotKey, list);
  }

  const out: MergedProposalGroup[] = [];

  for (const [slotKey, group] of bySlot.entries()) {
    const sorted = [...group].sort((a, b) => (b.confidence_score ?? 0) - (a.confidence_score ?? 0));
    const distinctValues = new Set(sorted.map((p) => extractFieldAndValue(p).value));
    const distinctProviders = [...new Set(sorted.map(providerOf))];
    const maxScore = sorted[0].confidence_score ?? 60;

    if (distinctProviders.length >= 2 && distinctValues.size === 1) {
      out.push({
        key: slotKey,
        agreement: 'agreed',
        providers: distinctProviders,
        mergedScore: Math.min(98, maxScore + 12 * (distinctProviders.length - 1)),
        primary: sorted[0],
        items: sorted,
      });
    } else if (distinctProviders.length >= 2 && distinctValues.size > 1) {
      out.push({
        key: slotKey,
        agreement: 'conflict',
        providers: distinctProviders,
        mergedScore: maxScore,
        primary: sorted[0],
        items: sorted,
      });
    } else {
      for (const item of sorted) {
        out.push({
          key: item.id,
          agreement: 'single',
          providers: [providerOf(item)],
          mergedScore: item.confidence_score ?? 60,
          primary: item,
          items: [item],
        });
      }
    }
  }

  return out.sort((a, b) => b.mergedScore - a.mergedScore);
}
