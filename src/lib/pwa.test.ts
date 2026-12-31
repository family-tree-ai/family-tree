import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isSafePwaCacheUrl } from './pwa';

describe('PWA service worker cache guardrails & web app manifest (Issue #30)', () => {
  const origin = 'https://family-tree-ai.github.io';

  it('allows same-origin static assets and app shell paths', () => {
    expect(isSafePwaCacheUrl('https://family-tree-ai.github.io/family-tree/', origin)).toBe(true);
    expect(isSafePwaCacheUrl('https://family-tree-ai.github.io/family-tree/dev/index.html', origin)).toBe(true);
    expect(isSafePwaCacheUrl('https://family-tree-ai.github.io/family-tree/assets/index-abc123.js', origin)).toBe(true);
    expect(isSafePwaCacheUrl('https://family-tree-ai.github.io/family-tree/icons/icon-192.png', origin)).toBe(true);
    expect(isSafePwaCacheUrl('https://family-tree-ai.github.io/family-tree/manifest.webmanifest', origin)).toBe(true);
  });

  it('strictly bypasses Supabase APIs, cross-origin URLs, auth/storage paths, and non-GET requests', () => {
    expect(isSafePwaCacheUrl('https://example.supabase.co/rest/v1/people', origin)).toBe(false);
    expect(isSafePwaCacheUrl('https://example.supabase.co/auth/v1/token', origin)).toBe(false);
    expect(isSafePwaCacheUrl('https://example.supabase.co/storage/v1/object/photos/a.jpg', origin)).toBe(false);
    expect(isSafePwaCacheUrl('https://family-tree-ai.github.io/rest/v1/people', origin)).toBe(false);
    expect(isSafePwaCacheUrl('https://family-tree-ai.github.io/auth/v1/user', origin)).toBe(false);
    expect(isSafePwaCacheUrl('https://family-tree-ai.github.io/storage/v1/object/x.png', origin)).toBe(false);
    expect(isSafePwaCacheUrl('https://family-tree-ai.github.io/functions/v1/research-worker', origin)).toBe(false);
    expect(isSafePwaCacheUrl('https://family-tree-ai.github.io/family-tree/index.html', origin, 'POST')).toBe(false);
  });

  it('ships a valid installable web app manifest with existing icon files', () => {
    const publicDir = path.resolve(process.cwd(), 'public');
    const manifestPath = path.join(publicDir, 'manifest.webmanifest');
    const raw = fs.readFileSync(manifestPath, 'utf8');
    const manifest = JSON.parse(raw) as {
      name: string;
      short_name: string;
      start_url: string;
      scope: string;
      display: string;
      background_color: string;
      theme_color: string;
      icons: { src: string; sizes: string; type: string; purpose?: string }[];
    };

    expect(manifest.name).toBe('My Family Tree');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('./');
    expect(manifest.scope).toBe('./');
    expect(manifest.icons.length).toBeGreaterThanOrEqual(3);

    const sizes = manifest.icons.map((i) => `${i.sizes}:${i.purpose ?? 'any'}`);
    expect(sizes).toContain('192x192:any');
    expect(sizes).toContain('512x512:any');
    expect(sizes).toContain('512x512:maskable');

    for (const icon of manifest.icons) {
      const iconPath = path.resolve(publicDir, icon.src);
      expect(fs.existsSync(iconPath), `Missing manifest icon: ${icon.src}`).toBe(true);
    }

    expect(fs.existsSync(path.join(publicDir, 'sw.js'))).toBe(true);
    expect(fs.existsSync(path.join(publicDir, 'icons', 'apple-touch-icon-180.png'))).toBe(true);
  });
});
