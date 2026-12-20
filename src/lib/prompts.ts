export type PromptStage = 'planner' | 'extractor' | 'verifier' | 'connection_verifier';
export type PromptProvider = 'default' | 'anthropic' | 'openai' | 'gemini';

export const PROMPT_STAGES: { id: PromptStage; label: string; requiredVars: string[] }[] = [
  { id: 'planner', label: 'Planner', requiredVars: ['person_name', 'birth_date', 'birth_place'] },
  { id: 'extractor', label: 'Page Reader / Extractor', requiredVars: ['person_name', 'source_text'] },
  { id: 'verifier', label: 'Cross-Model Verifier', requiredVars: ['person_name', 'proposals_json'] },
  { id: 'connection_verifier', label: 'Connection Verifier', requiredVars: ['source_person', 'target_person'] },
];

export const PROMPT_PROVIDERS: PromptProvider[] = ['default', 'anthropic', 'openai', 'gemini'];

/** 100% synthetic sample variables used to preview rendered prompts safely. */
export const SYNTHETIC_PREVIEW_VARS: Record<string, string> = {
  person_name: 'Arthur Rivermont (Synthetic)',
  birth_date: '1924-03-14',
  birth_place: 'Vienna, Austria',
  source_text: 'Synthetic Municipal Registry 1924: Arthur Rivermont, son of Joseph and Clara, born 14 Mar 1924.',
  proposals_json: '[{"field":"birth.date","value":"1924-03-14","source":"Synthetic Registry"}]',
  source_person: 'Arthur Rivermont (1924–2001, Vienna -> Haifa)',
  target_person: 'A. Rivermont (1924–2001, Austria -> Haifa)',
};

export function validatePromptTemplate(stage: PromptStage, body: string): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const trimmed = body.trim();
  if (trimmed.length < 30) {
    errors.push('Prompt body must be at least 30 characters.');
  }
  if (!trimmed.toLowerCase().includes('living')) {
    errors.push('Prompt must include mandatory living-people privacy instructions.');
  }
  const meta = PROMPT_STAGES.find((s) => s.id === stage);
  for (const v of meta?.requiredVars ?? []) {
    if (!trimmed.includes(`{{${v}}}`)) {
      errors.push(`Missing required placeholder: {{${v}}}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

export function renderPromptPreview(body: string, vars: Record<string, string> = SYNTHETIC_PREVIEW_VARS): string {
  return body.replace(/\{\{([a-z0-9_]+)\}\}/gi, (match, key: string) => vars[key] ?? match);
}
