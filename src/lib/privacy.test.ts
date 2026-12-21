import { describe, expect, it } from 'vitest';
import { DELETE_CONFIRMATION_TOKEN, formatPrivacyAction, isDeleteConfirmed } from './privacy';

describe('privacy self-service helpers', () => {
  it('requires exact DELETE confirmation token (ignoring surrounding whitespace)', () => {
    expect(isDeleteConfirmed(DELETE_CONFIRMATION_TOKEN)).toBe(true);
    expect(isDeleteConfirmed('  DELETE  ')).toBe(true);
    expect(isDeleteConfirmed('delete')).toBe(false);
    expect(isDeleteConfirmed('')).toBe(false);
    expect(isDeleteConfirmed('YES')).toBe(false);
  });

  it('formats all privacy access log actions cleanly', () => {
    expect(formatPrivacyAction('living_data_view')).toContain('Living');
    expect(formatPrivacyAction('tree_export')).toContain('export');
    expect(formatPrivacyAction('cross_tree_check')).toContain('privacy');
    expect(formatPrivacyAction('tree_deleted')).toContain('Tree');
    expect(formatPrivacyAction('account_deleted')).toContain('Account');
  });
});
