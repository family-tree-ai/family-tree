import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from './worker';
import { sanitizePublicTree } from './worker/publicTree';
import { isBotUserAgent } from './worker/renderers';

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'develop',
    SITE_URL: 'https://family-tree-dev.workers.dev',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_key',
    ASSETS: {
      fetch: vi.fn(async (input: RequestInfo | URL) => {
        const reqUrl =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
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

function makeCtx(): { ctx: ExecutionContext; pending: Promise<unknown>[] } {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: vi.fn((promise: Promise<unknown>) => {
      pending.push(promise);
    }),
    passThroughOnException: vi.fn(),
  } as unknown as ExecutionContext;
  return { ctx, pending };
}

/**
 * Fixture intentionally includes:
 * - Two deceased ancestors (married couple) and one deceased child
 * - Public non-fromSource document AND a restricted fromSource research copy
 * - Extra non-whitelisted fields on a deceased record (email, privateNotes)
 * - Two living descendants with sensitive fields (even if an upstream RPC regressed)
 */
const SYNTHETIC_GUEST_TREE_PAYLOAD = {
  home: 'p-living-owner',
  people: {
    'p-ancestor-1': {
      id: 'p-ancestor-1',
      firstName: 'Arthur',
      middleName: 'Henry',
      lastName: 'Alder',
      firstNameHe: 'ארתור',
      lastNameHe: 'אלדר',
      nickname: 'Art',
      sex: 'M',
      deceased: true,
      birth: { date: '1884-03-15', qualifier: 'about', place: 'Krakow, Poland' },
      death: { date: '1962-11-04', place: 'Haifa', cause: 'Natural causes' },
      burial: { date: '1962-11-05', place: 'Mount Carmel Cemetery' },
      photo: 'https://cdn.example.com/photos/arthur.jpg',
      bio: 'Watchmaker and community archivist who settled in Haifa in 1933.',
      facts: [{ label: 'Occupation', value: 'Master Watchmaker' }],
      documents: [
        {
          id: 'doc-public',
          name: 'ship-manifest.pdf',
          title: '1933 Passenger Arrival List',
          kind: 'pdf',
          url: 'https://cdn.example.com/docs/ship-manifest.pdf',
          fromSource: false,
        },
        {
          id: 'doc-source-copy',
          name: 'research-source.pdf',
          title: 'CONFIDENTIAL_SOURCE_COPY_WITH_LIVING_COUSIN',
          kind: 'pdf',
          url: 'https://cdn.example.com/docs/secret-source-copy.pdf',
          fromSource: true,
        },
      ],
      // Unexpected member-only fields must never be surfaced
      email: 'member-only-secret@example.com',
      privateNotes: 'INTERNAL_ADMIN_NOTE_DO_NOT_EXPOSE',
    },
    'p-ancestor-2': {
      id: 'p-ancestor-2',
      firstName: 'Clara',
      lastName: 'Birch',
      marriedName: 'Alder',
      sex: 'F',
      deceased: true,
      birth: { date: '1889', place: 'Vienna, Austria' },
      death: { date: '1971-07-20', place: 'Haifa' },
      documents: [],
    },
    'p-deceased-child': {
      id: 'p-deceased-child',
      firstName: 'Samuel',
      lastName: 'Alder',
      sex: 'M',
      deceased: true,
      birth: { date: '1918', place: 'Vienna, Austria' },
      death: { date: '1998', place: 'Tel Aviv' },
    },
    'p-living-owner': {
      id: 'p-living-owner',
      firstName: 'LivingOwnerFirst',
      lastName: 'LivingOwnerLast',
      sex: 'F',
      deceased: false,
      birth: { date: '1988-09-21', place: 'Secret Living Hometown' },
      bio: 'LIVING_PRIVATE_BIO_TEXT',
      notes: 'LIVING_PRIVATE_NOTES_TEXT',
      email: 'living.owner@private-example.com',
      photo: 'https://cdn.example.com/photos/living-owner.jpg',
      documents: [
        {
          id: 'doc-living',
          name: 'living-id.pdf',
          title: 'LIVING_PASSPORT_DOCUMENT',
          kind: 'pdf',
          url: 'https://cdn.example.com/docs/living-passport.pdf',
        },
      ],
    },
    'p-living-child': {
      id: 'p-living-child',
      firstName: 'LivingChildFirst',
      lastName: 'LivingChildLast',
      sex: 'M',
      deceased: false,
      birth: { date: '2016-02-10', place: 'Private Clinic' },
    },
  },
  unions: {
    'u-1': {
      id: 'u-1',
      partners: ['p-ancestor-1', 'p-ancestor-2'],
      children: ['p-deceased-child', 'p-living-owner'],
      kind: 'married',
    },
    'u-2': {
      id: 'u-2',
      partners: ['p-deceased-child', 'p-living-owner'],
      children: ['p-living-child'],
      kind: 'married',
    },
  },
};

function mockGuestTreeFetch(payload: unknown = SYNTHETIC_GUEST_TREE_PAYLOAD, status = 200) {
  const fetchSpy = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
    return new Response(JSON.stringify(payload), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetchSpy);
  return fetchSpy;
}

function installMockEdgeCache() {
  const store = new Map<string, Response>();
  const mockCache = {
    match: vi.fn(async (req: RequestInfo | URL) => {
      const key = typeof req === 'string' ? req : req instanceof URL ? req.toString() : req.url;
      const hit = store.get(key);
      return hit ? hit.clone() : undefined;
    }),
    put: vi.fn(async (req: RequestInfo | URL, res: Response) => {
      const key = typeof req === 'string' ? req : req instanceof URL ? req.toString() : req.url;
      store.set(key, res.clone());
    }),
    delete: vi.fn(async () => false),
  };
  vi.stubGlobal('caches', { default: mockCache });
  return { store, mockCache };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Cloudflare Worker entry point & bot/crawler endpoints (#6)', () => {
  it('returns environment status JSON on GET /healthz', async () => {
    const env = makeEnv({ APP_ENV: 'production', SITE_URL: 'https://family-tree-prod.workers.dev' });
    const { ctx } = makeCtx();
    const res = await worker.fetch(
      new Request('https://family-tree-prod.workers.dev/healthz'),
      env,
      ctx,
    );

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

  it('rejects non-GET/HEAD methods on /healthz and bot routes with 405', async () => {
    const env = makeEnv({ APP_ENV: 'production' });
    const { ctx } = makeCtx();

    for (const path of ['/healthz', '/robots.txt', '/sitemap.xml', '/llms.txt', '/llms-full.txt', '/person/p-ancestor-1']) {
      const res = await worker.fetch(
        new Request(`https://family-tree-prod.workers.dev${path}`, { method: 'POST' }),
        env,
        ctx,
      );
      expect(res.status).toBe(405);
      expect(res.headers.get('Allow')).toBe('GET, HEAD');
    }
  });

  it('serves Disallow robots.txt and X-Robots-Tag noindex in develop environment', async () => {
    const env = makeEnv({ APP_ENV: 'develop' });
    const { ctx } = makeCtx();
    const res = await worker.fetch(
      new Request('https://family-tree-dev.workers.dev/robots.txt'),
      env,
      ctx,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.text()).toBe('User-agent: *\nDisallow: /\n');
  });

  it('serves explicit public crawl rules and Sitemap in production robots.txt', async () => {
    const env = makeEnv({
      APP_ENV: 'production',
      SITE_URL: 'https://family-tree-prod.workers.dev',
    });
    const { ctx } = makeCtx();
    const res = await worker.fetch(
      new Request('https://family-tree-prod.workers.dev/robots.txt'),
      env,
      ctx,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('X-Robots-Tag')).toBeNull();
    const body = await res.text();
    expect(body).toContain('User-agent: *');
    expect(body).toContain('Allow: /');
    expect(body).toContain('Allow: /person/');
    expect(body).toContain('Allow: /llms.txt');
    expect(body).toContain('Disallow: /api/');
    expect(body).toContain('Disallow: /admin/');
    expect(body).toContain('Disallow: /auth/');
    expect(body).toContain('Sitemap: https://family-tree-prod.workers.dev/sitemap.xml');
  });

  it('returns structured 404 JSON on unknown /api/* paths instead of SPA fallback', async () => {
    const env = makeEnv();
    const { ctx } = makeCtx();
    const res = await worker.fetch(
      new Request('https://family-tree-dev.workers.dev/api/unknown'),
      env,
      ctx,
    );

    expect(res.status).toBe(404);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    expect(await res.json()).toEqual({
      error: 'not_found',
      message: 'API route not found.',
    });
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });

  it('fetches public tree data exclusively via Supabase guest_tree() RPC using publishable key', async () => {
    const fetchSpy = mockGuestTreeFetch();
    const env = makeEnv({
      APP_ENV: 'production',
      SITE_URL: 'https://family-tree-prod.workers.dev',
    });
    const { ctx } = makeCtx();

    const res = await worker.fetch(
      new Request('https://family-tree-prod.workers.dev/sitemap.xml'),
      env,
      ctx,
    );

    expect(res.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchSpy.mock.calls[0];
    expect(String(calledUrl)).toBe('https://example.supabase.co/rest/v1/rpc/guest_tree');
    expect(calledInit?.method).toBe('POST');
    const headers = new Headers(calledInit?.headers);
    expect(headers.get('apikey')).toBe('sb_publishable_test_key');
    expect(headers.get('Authorization')).toBe('Bearer sb_publishable_test_key');
  });

  it('generates valid /sitemap.xml containing only deceased ancestors and sets caching headers in production', async () => {
    mockGuestTreeFetch();
    const env = makeEnv({
      APP_ENV: 'production',
      SITE_URL: 'https://family-tree-prod.workers.dev',
    });
    const { ctx } = makeCtx();

    const res = await worker.fetch(
      new Request('https://family-tree-prod.workers.dev/sitemap.xml'),
      env,
      ctx,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('application/xml');
    expect(res.headers.get('Cache-Control')).toContain('s-maxage=3600');
    expect(res.headers.get('Cache-Control')).toContain('stale-while-revalidate=86400');
    expect(res.headers.get('X-Robots-Tag')).toBeNull();

    const xml = await res.text();
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<loc>https://family-tree-prod.workers.dev/</loc>');
    expect(xml).toContain('<loc>https://family-tree-prod.workers.dev/llms.txt</loc>');
    expect(xml).toContain('<loc>https://family-tree-prod.workers.dev/person/p-ancestor-1</loc>');
    expect(xml).toContain('<loc>https://family-tree-prod.workers.dev/person/p-ancestor-2</loc>');
    expect(xml).toContain('<loc>https://family-tree-prod.workers.dev/person/p-deceased-child</loc>');
    expect(xml).not.toContain('p-living-owner');
    expect(xml).not.toContain('p-living-child');
  });

  it('adds X-Robots-Tag noindex and no-store on /sitemap.xml, /llms.txt, and /person/:id in develop', async () => {
    mockGuestTreeFetch();
    const env = makeEnv({ APP_ENV: 'develop' });
    const { ctx } = makeCtx();

    for (const path of ['/sitemap.xml', '/llms.txt', '/llms-full.txt', '/person/p-ancestor-1', '/person/p-ancestor-1.md']) {
      const res = await worker.fetch(
        new Request(`https://family-tree-dev.workers.dev${path}`),
        env,
        ctx,
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
      expect(res.headers.get('Cache-Control')).toBe('no-store');
    }
  });

  it('renders structured /llms.txt and /llms-full.txt Markdown summaries for deceased ancestors only', async () => {
    mockGuestTreeFetch();
    const env = makeEnv({
      APP_ENV: 'production',
      SITE_URL: 'https://family-tree-prod.workers.dev',
    });
    const { ctx } = makeCtx();

    const llmsRes = await worker.fetch(
      new Request('https://family-tree-prod.workers.dev/llms.txt'),
      env,
      ctx,
    );
    expect(llmsRes.status).toBe(200);
    expect(llmsRes.headers.get('Content-Type')).toContain('text/markdown');
    const llmsText = await llmsRes.text();
    expect(llmsText).toContain('# My Family Tree');
    expect(llmsText).toContain('## Deceased Ancestors (3)');
    expect(llmsText).toContain('[Arthur Henry Alder](https://family-tree-prod.workers.dev/person/p-ancestor-1.md)');
    expect(llmsText).toContain('1884–1962');
    expect(llmsText).toContain('Krakow, Poland');

    const fullRes = await worker.fetch(
      new Request('https://family-tree-prod.workers.dev/llms-full.txt'),
      env,
      ctx,
    );
    expect(fullRes.status).toBe(200);
    const fullText = await fullRes.text();
    expect(fullText).toContain('Watchmaker and community archivist');
    expect(fullText).toContain('1933 Passenger Arrival List');
    expect(fullText).toContain('Master Watchmaker');
  });

  it('renders semantic HTML with Open Graph, Schema.org Person JSON-LD, and SPA handoff on /person/:id', async () => {
    mockGuestTreeFetch();
    const env = makeEnv({
      APP_ENV: 'production',
      SITE_URL: 'https://family-tree-prod.workers.dev',
    });
    const { ctx } = makeCtx();

    const res = await worker.fetch(
      new Request('https://family-tree-prod.workers.dev/person/p-ancestor-1', {
        headers: { 'User-Agent': 'curl/8.7.1' },
      }),
      env,
      ctx,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/html');
    const html = await res.text();
    expect(html).toContain('<title>Arthur Henry Alder (1884–1962) — My Family Tree</title>');
    expect(html).toContain('<meta name="description"');
    expect(html).toContain('<meta name="robots" content="index, follow" />');
    expect(html).toContain('<meta property="og:type" content="profile" />');
    expect(html).toContain('<meta property="og:image" content="https://cdn.example.com/photos/arthur.jpg" />');
    expect(html).toContain('https://family-tree-prod.workers.dev/#p=p-ancestor-1');
    expect(html).toContain('1933 Passenger Arrival List');

    // Parse embedded Schema.org JSON-LD and assert structure
    const jsonLdMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    expect(jsonLdMatch).not.toBeNull();
    const jsonLd = JSON.parse(jsonLdMatch![1]);
    expect(jsonLd['@context']).toBe('https://schema.org');
    expect(jsonLd['@type']).toBe('Person');
    expect(jsonLd.name).toBe('Arthur Henry Alder');
    expect(jsonLd.birthDate).toBe('1884-03-15');
    expect(jsonLd.birthPlace).toEqual({ '@type': 'Place', name: 'Krakow, Poland' });
    expect(jsonLd.deathDate).toBe('1962-11-04');
    expect(jsonLd.spouse).toEqual([
      {
        '@type': 'Person',
        name: 'Clara Birch',
        url: 'https://family-tree-prod.workers.dev/person/p-ancestor-2',
      },
    ]);
    // Only deceased child is listed; living child is excluded!
    expect(jsonLd.children).toEqual([
      {
        '@type': 'Person',
        name: 'Samuel Alder',
        url: 'https://family-tree-prod.workers.dev/person/p-deceased-child',
      },
    ]);
  });

  it('renders Markdown profile on /person/:id.md and returns 404 for living or unknown IDs', async () => {
    mockGuestTreeFetch();
    const env = makeEnv({
      APP_ENV: 'production',
      SITE_URL: 'https://family-tree-prod.workers.dev',
    });
    const { ctx } = makeCtx();

    const okRes = await worker.fetch(
      new Request('https://family-tree-prod.workers.dev/person/p-ancestor-1.md'),
      env,
      ctx,
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('Content-Type')).toContain('text/markdown');
    const md = await okRes.text();
    expect(md).toContain('# Arthur Henry Alder (1884–1962)');
    expect(md).toContain('- Born: about 1884-03-15, Krakow, Poland');
    expect(md).toContain('[Samuel Alder](https://family-tree-prod.workers.dev/person/p-deceased-child.md)');

    for (const privatePath of [
      '/person/p-living-owner',
      '/person/p-living-owner.md',
      '/person/p-living-child',
      '/person/does-not-exist',
    ]) {
      const res = await worker.fetch(
        new Request(`https://family-tree-prod.workers.dev${privatePath}`),
        env,
        ctx,
      );
      expect(res.status).toBe(404);
      expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      const text = await res.text();
      expect(text).not.toContain('LivingOwnerFirst');
      expect(text).not.toContain('LivingChildFirst');
    }
  });

  it('PRIVACY PROOF: never leaks any living person details, fromSource copies, notes, or emails across ALL bot endpoints', async () => {
    mockGuestTreeFetch();
    const env = makeEnv({
      APP_ENV: 'production',
      SITE_URL: 'https://family-tree-prod.workers.dev',
    });
    const { ctx } = makeCtx();

    const forbiddenStrings = [
      'p-living-owner',
      'p-living-child',
      'LivingOwnerFirst',
      'LivingOwnerLast',
      'LivingChildFirst',
      'LivingChildLast',
      '1988-09-21',
      '2016-02-10',
      'Secret Living Hometown',
      'Private Clinic',
      'LIVING_PRIVATE_BIO_TEXT',
      'LIVING_PRIVATE_NOTES_TEXT',
      'living.owner@private-example.com',
      'living-owner.jpg',
      'LIVING_PASSPORT_DOCUMENT',
      'living-passport.pdf',
      'CONFIDENTIAL_SOURCE_COPY_WITH_LIVING_COUSIN',
      'secret-source-copy.pdf',
      'member-only-secret@example.com',
      'INTERNAL_ADMIN_NOTE_DO_NOT_EXPOSE',
    ];

    const requests = [
      new Request('https://family-tree-prod.workers.dev/sitemap.xml'),
      new Request('https://family-tree-prod.workers.dev/llms.txt'),
      new Request('https://family-tree-prod.workers.dev/llms-full.txt'),
      new Request('https://family-tree-prod.workers.dev/person/p-ancestor-1'),
      new Request('https://family-tree-prod.workers.dev/person/p-ancestor-1.md'),
      new Request('https://family-tree-prod.workers.dev/person/p-deceased-child'),
      new Request('https://family-tree-prod.workers.dev/person/p-deceased-child.md'),
      new Request('https://family-tree-prod.workers.dev/person/p-living-owner'),
      new Request('https://family-tree-prod.workers.dev/person/p-living-owner.md'),
      new Request('https://family-tree-prod.workers.dev/', {
        headers: { 'User-Agent': 'GPTBot/1.0 (+https://openai.com/gptbot)' },
      }),
    ];

    for (const req of requests) {
      const res = await worker.fetch(req, env, ctx);
      const body = await res.text();
      for (const secret of forbiddenStrings) {
        expect(body, `Leaked "${secret}" on ${req.url}`).not.toContain(secret);
      }
    }
  });

  it('serves semantic HTML overview on / to search/AI bots while keeping interactive SPA for humans and curl', async () => {
    mockGuestTreeFetch();
    const env = makeEnv({
      APP_ENV: 'production',
      SITE_URL: 'https://family-tree-prod.workers.dev',
    });
    const { ctx } = makeCtx();

    // Human browser gets the Vite SPA via env.ASSETS
    const humanRes = await worker.fetch(
      new Request('https://family-tree-prod.workers.dev/', {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
        },
      }),
      env,
      ctx,
    );
    expect(humanRes.status).toBe(200);
    expect(humanRes.headers.get('Vary')).toBe('User-Agent');
    expect(await humanRes.text()).toContain('SPA Shell');
    expect(env.ASSETS.fetch).toHaveBeenCalledTimes(1);

    // Search/AI bot gets server-rendered semantic HTML
    const botRes = await worker.fetch(
      new Request('https://family-tree-prod.workers.dev/', {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' },
      }),
      env,
      ctx,
    );
    expect(botRes.status).toBe(200);
    expect(botRes.headers.get('Vary')).toBe('User-Agent');
    const botHtml = await botRes.text();
    expect(botHtml).toContain('Public Historical Family Tree');
    expect(botHtml).toContain('Arthur Henry Alder');
    expect(botHtml).toContain('"@type":"CollectionPage"');
    expect(botHtml).not.toContain('LivingOwnerFirst');
  });

  it('uses Cloudflare Cache API in production and bypasses cache in develop', async () => {
    const fetchSpy = mockGuestTreeFetch();
    const { mockCache } = installMockEdgeCache();
    const prodEnv = makeEnv({
      APP_ENV: 'production',
      SITE_URL: 'https://family-tree-prod.workers.dev',
    });

    // First production request: cache MISS, populates cache via ctx.waitUntil
    const first = makeCtx();
    const res1 = await worker.fetch(
      new Request('https://family-tree-prod.workers.dev/llms.txt'),
      prodEnv,
      first.ctx,
    );
    await Promise.all(first.pending);
    expect(res1.status).toBe(200);
    expect(res1.headers.get('X-Edge-Cache')).toBe('MISS');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(mockCache.put).toHaveBeenCalledTimes(1);

    // Second production request: cache HIT, zero extra Supabase calls
    const second = makeCtx();
    const res2 = await worker.fetch(
      new Request('https://family-tree-prod.workers.dev/llms.txt'),
      prodEnv,
      second.ctx,
    );
    expect(res2.status).toBe(200);
    expect(res2.headers.get('X-Edge-Cache')).toBe('HIT');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(await res2.text()).toContain('Arthur Henry Alder');

    // Develop request: never writes to edge cache, always calls upstream with no-store
    const devEnv = makeEnv({ APP_ENV: 'develop' });
    const third = makeCtx();
    const res3 = await worker.fetch(
      new Request('https://family-tree-dev.workers.dev/llms.txt'),
      devEnv,
      third.ctx,
    );
    expect(res3.status).toBe(200);
    expect(res3.headers.get('Cache-Control')).toBe('no-store');
    expect(res3.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(mockCache.put).toHaveBeenCalledTimes(1);
  });

  it('escapes HTML and JSON-LD safely against XSS payloads in ancestor data', async () => {
    mockGuestTreeFetch({
      home: null,
      people: {
        'p-xss': {
          id: 'p-xss',
          firstName: '<b>Ada</b>',
          lastName: '</script><script>alert(1)</script>',
          sex: 'F',
          deceased: true,
          bio: 'Bio with <img src=x onerror=alert(1)> and </script>.',
        },
      },
      unions: {},
    });
    const env = makeEnv({
      APP_ENV: 'production',
      SITE_URL: 'https://family-tree-prod.workers.dev',
    });
    const { ctx } = makeCtx();

    const res = await worker.fetch(
      new Request('https://family-tree-prod.workers.dev/person/p-xss'),
      env,
      ctx,
    );
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<img src=x onerror=alert(1)>');
    expect(html).toContain('&lt;b&gt;Ada&lt;/b&gt;');
  });

  it('handles upstream Supabase failures gracefully with 503 on bot endpoints and SPA fallback on bot /', async () => {
    mockGuestTreeFetch({ error: 'db down' }, 500);
    const { mockCache } = installMockEdgeCache();
    const env = makeEnv({
      APP_ENV: 'production',
      SITE_URL: 'https://family-tree-prod.workers.dev',
    });
    const { ctx, pending } = makeCtx();

    const sitemapRes = await worker.fetch(
      new Request('https://family-tree-prod.workers.dev/sitemap.xml'),
      env,
      ctx,
    );
    expect(sitemapRes.status).toBe(503);
    expect(sitemapRes.headers.get('Cache-Control')).toBe('no-store');
    expect(mockCache.put).not.toHaveBeenCalled();

    const botHomeRes = await worker.fetch(
      new Request('https://family-tree-prod.workers.dev/', {
        headers: { 'User-Agent': 'ClaudeBot/1.0' },
      }),
      env,
      ctx,
    );
    await Promise.all(pending);
    expect(botHomeRes.status).toBe(200);
    expect(botHomeRes.headers.get('Cache-Control')).toBe('no-store');
    expect(await botHomeRes.text()).toContain('SPA Shell');
    expect(mockCache.put).not.toHaveBeenCalled();
  });

  it('delegates SPA and static pages such as /privacy.html to env.ASSETS with security headers', async () => {
    const env = makeEnv({ APP_ENV: 'develop' });
    const { ctx } = makeCtx();
    const res = await worker.fetch(
      new Request('https://family-tree-dev.workers.dev/privacy.html'),
      env,
      ctx,
    );

    expect(res.status).toBe(200);
    expect(env.ASSETS.fetch).toHaveBeenCalledTimes(1);
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(await res.text()).toContain('Privacy Policy');
  });

  it('recognizes major search and AI bot User-Agents accurately', () => {
    expect(isBotUserAgent('Mozilla/5.0 (compatible; Googlebot/2.1)')).toBe(true);
    expect(isBotUserAgent('GPTBot/1.0')).toBe(true);
    expect(isBotUserAgent('ClaudeBot/1.0')).toBe(true);
    expect(isBotUserAgent('PerplexityBot/1.0')).toBe(true);
    expect(isBotUserAgent('Mozilla/5.0 (Windows NT 10.0) Chrome/131.0.0.0')).toBe(false);
    expect(isBotUserAgent('curl/8.7.1')).toBe(false);
    expect(isBotUserAgent(null)).toBe(false);
  });

  it('sanitizes unsafe URLs and strips non-deceased people in sanitizePublicTree', () => {
    const tree = sanitizePublicTree({
      home: 'p-live',
      people: {
        'p-live': { id: 'p-live', firstName: 'Live', lastName: 'User', deceased: false },
        'p-dec': {
          id: 'p-dec',
          firstName: 'Past',
          lastName: 'User',
          deceased: true,
          photo: 'javascript:alert(1)',
          documents: [
            { id: 'd1', name: 'local.pdf', kind: 'pdf', url: 'local:secret.pdf' },
            { id: 'd2', name: 'ok.pdf', kind: 'pdf', url: 'https://cdn.example.com/ok.pdf' },
          ],
        },
      },
      unions: {},
    });

    expect(tree.homePersonId).toBeNull();
    expect(tree.deceasedList).toHaveLength(1);
    const dec = tree.deceased.get('p-dec')!;
    expect(dec.photo).toBeUndefined();
    expect(dec.documents).toEqual([
      { id: 'd2', name: 'ok.pdf', kind: 'pdf', url: 'https://cdn.example.com/ok.pdf' },
    ]);
  });
});
