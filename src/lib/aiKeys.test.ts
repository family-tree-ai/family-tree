import { describe, it, expect } from 'vitest';
import { AI_PROVIDERS, formatUsd, maskApiKey, validateApiKeyFormat } from './aiKeys';

describe('aiKeys helpers', () => {
  it('defines Anthropic, OpenAI, and Google Gemini provider metadata', () => {
    expect(AI_PROVIDERS.map((p) => p.id)).toEqual(['anthropic', 'openai', 'gemini']);
    expect(AI_PROVIDERS.find((p) => p.id === 'gemini')?.consoleUrl).toBe('https://aistudio.google.com/api-keys');
  });

  it('validates provider key prefixes and minimum length', () => {
    const ant = ['sk', 'ant', 'synthetic', '4f2c'].join('-');
    const oai = ['sk', 'synthetic', '9a1b'].join('-');
    const gemLegacy = ['AIza', 'SyntheticKey', '7788'].join('');
    const gemAq = ['AQ.', 'SyntheticKey', '6655'].join('');

    expect(validateApiKeyFormat('anthropic', ant).ok).toBe(true);
    expect(validateApiKeyFormat('anthropic', oai).ok).toBe(false);
    expect(validateApiKeyFormat('openai', oai).ok).toBe(true);
    expect(validateApiKeyFormat('gemini', gemLegacy).ok).toBe(true);
    expect(validateApiKeyFormat('gemini', gemAq).ok).toBe(true);
    expect(validateApiKeyFormat('gemini', oai).ok).toBe(false);
    expect(validateApiKeyFormat('gemini', 'short').ok).toBe(false);
  });

  it('masks keys cleanly without exposing middle characters', () => {
    const ant = ['sk', 'ant', 'synthetic', '4f2c'].join('-');
    const oai = ['sk', 'proj', 'synthetic', '9a1b'].join('-');
    const gemLegacy = ['AIza', 'SyntheticKey', '7788'].join('');
    const gemAq = ['AQ.', 'SyntheticKey', '6655'].join('');

    expect(maskApiKey(ant)).toBe('sk-ant-…4f2c');
    expect(maskApiKey(oai)).toBe('sk-proj-…9a1b');
    expect(maskApiKey(gemLegacy)).toBe('AIza…7788');
    expect(maskApiKey(gemAq)).toBe('AQ.…6655');
  });

  it('formats USD spend safely', () => {
    expect(formatUsd(0)).toBe('$0.00');
    expect(formatUsd(null)).toBe('$0.00');
    expect(formatUsd(1.5)).toBe('$1.50');
    expect(formatUsd('0.1234')).toBe('$0.12');
  });
});
