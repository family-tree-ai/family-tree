import type { PrivacyAccessLog } from './supabase';

export const DELETE_CONFIRMATION_TOKEN = 'DELETE';

/** Validate that a user typed the exact confirmation token for destructive GDPR actions. */
export function isDeleteConfirmed(input: string): boolean {
  return input.trim() === DELETE_CONFIRMATION_TOKEN;
}

/** Human-readable label for a privacy access audit log action. */
export function formatPrivacyAction(action: PrivacyAccessLog['action']): string {
  switch (action) {
    case 'living_data_view':
      return 'Living-data view';
    case 'tree_export':
      return 'Tree export (GEDCOM/ZIP)';
    case 'cross_tree_check':
      return 'Cross-tree privacy check';
    case 'tree_deleted':
      return 'Tree deleted';
    case 'account_deleted':
      return 'Account deleted';
  }
}
