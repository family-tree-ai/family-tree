import { describe, expect, it, vi } from 'vitest';
import worker from './worker';

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'develop',
    SITE_URL: 'https://family-tree-dev.workers.dev',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_key',
    ASSETS: {
      fetch: vi.fn(async (input: RequestInfo | URL) => {
        const reqUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const pathname = new URL(reqUrl).pathname;
        if (pathname === '/privacy.html') {
          return new Response('<html><body>Privacy Policy</body></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        }
        return new Response('<html><body>SPA Shell</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }),
    } as unknown as Fetcher,
    ...overrides,
  };
}

const dummyCtx = {
  waitUntil: vi.fn(),
  passThroughOnException: vi.fn(),
} as unknown as ExecutionContext;

describe('Cloudflare Worker entry point', () => {
  it('returns environment status JSON on GET /healthz', async () => {
    const env = makeEnv({ APP_ENV: 'production', SITE_URL: 'https://family-tree-prod.workers.dev' });
    const res = await worker.fetch(new Request('https://family-tree-prod.workers.dev/healthz'), env, dummyCtx);

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('X-Robots-Tag')).toBeNull();

    const body = await res.json();
    expect(body).toEqual({
      ok: true,
      env: 'production',
      siteUrl: 'https://family-tree-prod.workers.dev',
      supabaseConfigured: true,
    });
  });

  it('rejects non-GET/HEAD methods on /healthz with 405', async () => {
    const env = makeEnv();
    const res = await worker.fetch(
      new Request('https://family-tree-dev.workers.dev/healthz', { method: 'POST' }),
      env,
      dummyCtx,
    );
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('GET, HEAD');
  });

  it('serves Disallow robots.txt and X-Robots-Tag in develop environment', async () => {
    const env = makeEnv({ APP_ENV: 'develop' });
    const res = await worker.fetch(new Request('https://family-tree-dev.workers.dev/robots.txt'), env, dummyCtx);

    expect(res.status).toBe(200);
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(await res.text()).toBe('User-agent: *\nDisallow: /\n');
  });

  it('serves Allow robots.txt without noindex header in production environment', async () => {
    const env = makeEnv({ APP_ENV: 'production' });
    const res = await worker.fetch(new Request('https://family-tree-prod.workers.dev/robots.txt'), env, dummyCtx);

    expect(res.status).toBe(200);
    expect(res.headers.get('X-Robots-Tag')).toBeNull();
    expect(await res.text()).toBe('User-agent: *\nAllow: /\nDisallow: /api/\n');
  });

  it('returns structured 404 JSON on unknown /api/* paths instead of SPA fallback', async () => {
    const env = makeEnv();
    const res = await worker.fetch(new Request('https://family-tree-dev.workers.dev/api/unknown'), env, dummyCtx);

    expect(res.status).toBe(404);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    expect(await res.json()).toEqual({
      error: 'not_found',
      message: 'API route not found.',
    });
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });

  it('returns 404 on /sitemap.xml until public sitemap generation is enabled', async () => {
    const env = makeEnv({ APP_ENV: 'production' });
    const res = await worker.fetch(new Request('https://family-tree-prod.workers.dev/sitemap.xml'), env, dummyCtx);

    expect(res.status).toBe(404);
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });

  it('delegates SPA and static pages such as /privacy.html to env.ASSETS with security headers', async () => {
    const env = makeEnv({ APP_ENV: 'develop' });
    const res = await worker.fetch(new Request('https://family-tree-dev.workers.dev/privacy.html'), env, dummyCtx);

    expect(res.status).toBe(200);
    expect(env.ASSETS.fetch).toHaveBeenCalledTimes(1);
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(await res.text()).toContain('Privacy Policy');
  });
});
