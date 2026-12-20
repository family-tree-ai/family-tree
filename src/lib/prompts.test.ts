import { describe, it, expect } from 'vitest';
import { renderPromptPreview, validatePromptTemplate } from './prompts';

describe('AI prompt template helpers', () => {
  it('accepts a valid planner prompt with required placeholders and living-people privacy rule', () => {
    const body =
      'Plan genealogical queries for {{person_name}} ({{birth_date}}, {{birth_place}}). Never expose private details of living people.';
    const res = validatePromptTemplate('planner', body);
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
  });

  it('rejects prompts missing mandatory living-people privacy rule or required placeholders', () => {
    const noPrivacy = 'Plan genealogical queries for {{person_name}} ({{birth_date}}, {{birth_place}}).';
    const r1 = validatePromptTemplate('planner', noPrivacy);
    expect(r1.ok).toBe(false);
    expect(r1.errors.some((e) => e.toLowerCase().includes('living'))).toBe(true);

    const missingVar = 'Extract details for {{person_name}}. Never store private details of living individuals.';
    const r2 = validatePromptTemplate('extractor', missingVar);
    expect(r2.ok).toBe(false);
    expect(r2.errors.some((e) => e.includes('{{source_text}}'))).toBe(true);
  });

  it('renders synthetic sample variables into preview text without leaving known placeholders unreplaced', () => {
    const rendered = renderPromptPreview('Investigate {{person_name}} born {{birth_date}} in {{birth_place}}.');
    expect(rendered).toContain('Arthur Rivermont (Synthetic)');
    expect(rendered).toContain('1924-03-14');
    expect(rendered).toContain('Vienna, Austria');
    expect(rendered).not.toContain('{{person_name}}');
  });
});
