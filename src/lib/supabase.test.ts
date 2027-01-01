import { describe, it, expect } from 'vitest';
import { DEFAULT_TREE_ID, storageObjectPath, treeRoleToAppRole } from './supabase';

describe('multi-tree helpers', () => {
  it('maps tree membership roles to app UI roles', () => {
    expect(treeRoleToAppRole('owner')).toBe('admin');
    expect(treeRoleToAppRole('editor')).toBe('member');
    expect(treeRoleToAppRole('viewer')).toBe('viewer');
  });

  it('builds tree_id-scoped Storage paths for photos and documents', () => {
    const treeId = '11111111-2222-3333-4444-555555555555';
    expect(storageObjectPath(treeId, 'photo', 'p-1', 'avatar.png', 'abc-123')).toBe(
      `trees/${treeId}/p-1/abc-123.jpg`,
    );
    expect(storageObjectPath(treeId, 'doc', 'p 1/bad', 'Birth Certificate.PDF', 'def-456')).toBe(
      `trees/${treeId}/docs/p_1_bad/def-456.pdf`,
    );
    expect(storageObjectPath(DEFAULT_TREE_ID, 'doc', 'p-2', 'no-extension', 'ghi-789')).toBe(
      `trees/${DEFAULT_TREE_ID}/docs/p-2/ghi-789.bin`,
    );
  });
});
