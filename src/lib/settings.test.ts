import { describe, it, expect } from 'vitest';
import { DEFAULT_NOTIFICATION_PREFS, normalizeNotificationPrefs } from './settings';

describe('settings helpers', () => {
  it('returns default notification preferences when raw value is missing', () => {
    expect(normalizeNotificationPrefs(undefined)).toEqual(DEFAULT_NOTIFICATION_PREFS);
    expect(normalizeNotificationPrefs(null)).toEqual(DEFAULT_NOTIFICATION_PREFS);
  });

  it('preserves explicit false toggles while filling omitted keys with defaults', () => {
    expect(normalizeNotificationPrefs({ research_completed: false })).toEqual({
      research_completed: false,
      connection_match: true,
      backup_reminders: true,
    });
    expect(normalizeNotificationPrefs({ backup_reminders: false, connection_match: false })).toEqual({
      research_completed: true,
      connection_match: false,
      backup_reminders: false,
    });
  });
});
