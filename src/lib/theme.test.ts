import { describe, expect, it } from 'vitest';
import { THEME_COLOR, THEME_MODES, initialTheme, resolveTheme } from './theme';

describe('theme utilities', () => {
  it('exposes the three supported theme modes', () => {
    expect(THEME_MODES).toEqual(['system', 'light', 'dark']);
  });

  it('resolves explicit light and dark modes regardless of system preference', () => {
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('light', false)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('dark', true)).toBe('dark');
  });

  it('resolves system mode from prefersDark flag', () => {
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('system', true)).toBe('dark');
  });

  it('maps Botanical Workspace theme colors for light and dark chrome', () => {
    expect(THEME_COLOR.light).toBe('#eef2e8');
    expect(THEME_COLOR.dark).toBe('#0d110c');
  });

  it('defaults to system when storage is unavailable or unset', () => {
    expect(initialTheme()).toBe('system');
  });
});
