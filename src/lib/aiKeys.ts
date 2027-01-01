export type AiProvider = 'anthropic' | 'openai' | 'gemini';

export interface AiProviderConfig {
  id: AiProvider;
  name: string;
  modelLabel: string;
  consoleName: string;
  consoleUrl: string;
  keyPrefix: string;
  placeholder: string;
}

export const AI_PROVIDERS: AiProviderConfig[] = [
  {
    id: 'anthropic',
    name: 'Anthropic (Claude)',
    modelLabel: 'Claude',
    consoleName: 'Anthropic Console',
    consoleUrl: 'https://console.anthropic.com/settings/keys',
    keyPrefix: 'sk-ant-',
    placeholder: 'sk-ant-…',
  },
  {
    id: 'openai',
    name: 'OpenAI (GPT)',
    modelLabel: 'GPT',
    consoleName: 'OpenAI Platform',
    consoleUrl: 'https://platform.openai.com/api-keys',
    keyPrefix: 'sk-',
    placeholder: 'sk-…',
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    modelLabel: 'Gemini',
    consoleName: 'Google AI Studio',
    consoleUrl: 'https://aistudio.google.com/api-keys',
    keyPrefix: 'AQ.',
    placeholder: 'AQ.… / AIza…',
  },
];

export function validateApiKeyFormat(provider: AiProvider, rawKey: string): { ok: boolean; error?: string } {
  const key = rawKey.trim();
  if (key.length < 10) return { ok: false, error: 'Key is too short.' };
  if (provider === 'anthropic' && !key.startsWith('sk-ant-')) {
    return { ok: false, error: 'Anthropic keys start with sk-ant-.' };
  }
  if (provider === 'openai' && !key.startsWith('sk-')) {
    return { ok: false, error: 'OpenAI keys start with sk-.' };
  }
  if (provider === 'gemini' && !key.startsWith('AQ.') && !key.startsWith('AIza')) {
    return { ok: false, error: 'Google Gemini keys start with AQ. or AIza.' };
  }
  return { ok: true };
}

export function maskApiKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (trimmed.length <= 8) return `…${trimmed.slice(-4)}`;
  const prefix = trimmed.startsWith('sk-ant-')
    ? 'sk-ant-'
    : trimmed.startsWith('sk-proj-')
      ? 'sk-proj-'
      : trimmed.startsWith('sk-')
        ? 'sk-'
        : trimmed.startsWith('AQ.')
          ? 'AQ.'
          : trimmed.startsWith('AIza')
            ? 'AIza'
            : trimmed.slice(0, 4);
  return `${prefix}…${trimmed.slice(-4)}`;
}

export function formatUsd(amount: number | string | null | undefined): string {
  const n = Number(amount ?? 0);
  if (!Number.isFinite(n) || n <= 0) return '$0.00';
  return `$${n.toFixed(2)}`;
}
