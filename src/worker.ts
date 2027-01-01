/**
 * Cloudflare Worker entry point for My Family Tree (Workers with Static Assets).
 *
 * Responsibilities:
 * - Serves built Vite SPA static assets via `env.ASSETS.fetch(request)`.
 * - Exposes `/healthz` for deployment smoke tests and environment verification.
 * - Serves environment-aware `/robots.txt` (`Disallow: /` + `X-Robots-Tag: noindex, nofollow`
 *   outside production; explicit public crawl rules + `Sitemap:` in production).
 * - Exposes crawlable public tree endpoints for search & AI bots (#6):
 *   `/sitemap.xml`, `/llms.txt`, `/llms-full.txt`, `/person/:id`, `/person/:id.md`,
 *   and semantic HTML overview on `/` for bot user-agents — fetching data exclusively
 *   via Supabase's `guest_tree()` RPC with the publishable key and rendering deceased
 *   ancestors only.
 * - Caches production public bot responses using Cloudflare Cache API + `Cache-Control`
 *   (`s-maxage` + `stale-while-revalidate`) so crawler traffic does not overload Supabase.
 * - Applies baseline security headers without buffering static asset bodies.
 */

import { fetchPublicTree, type PublicTree } from './worker/publicTree';
import {
  isBotUserAgent,
  normalizeSiteUrl,
  renderHomeBotHtml,
  renderLlmsFullTxt,
  renderLlmsTxt,
  renderPersonHtml,
  renderPersonMarkdown,
  renderRobotsTxt,
  renderSitemapXml,
} from './worker/renderers';

const EDGE_CACHE_CONTROL = 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400';

function isProductionEnv(env: Env): boolean {
  return env.APP_ENV === 'production';
}

function getDefaultCache(): Cache | null {
  if (typeof caches === 'undefined') return null;
  return caches.default ?? null;
}

function applySecurityHeaders(response: Response, env: Env, extraHeaders?: Record<string, string>): Response {
  const headers = new Headers(response.headers);
  if (!headers.has('X-Content-Type-Options')) {
    headers.set('X-Content-Type-Options', 'nosniff');
  }
  if (!headers.has('Referrer-Policy')) {
    headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  }
  if (!isProductionEnv(env) && !headers.has('X-Robots-Tag')) {
    headers.set('X-Robots-Tag', 'noindex, nofollow');
  }
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      headers.set(key, value);
    }
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function methodNotAllowed(env: Env, contentType = 'text/plain; charset=utf-8'): Response {
  const body =
    contentType.includes('json')
      ? JSON.stringify({ error: 'method_not_allowed' })
      : 'Method Not Allowed';

  return applySecurityHeaders(
    new Response(body, {
      status: 405,
      headers: {
        'Content-Type': contentType,
        Allow: 'GET, HEAD',
        'Cache-Control': 'no-store',
      },
    }),
    env,
  );
}

function handleHealthz(request: Request, env: Env): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed(env, 'application/json; charset=utf-8');
  }

  const payload = {
    ok: true,
    env: env.APP_ENV || 'unknown',
    siteUrl: env.SITE_URL || '',
    supabaseConfigured: Boolean(env.SUPABASE_URL && env.SUPABASE_PUBLISHABLE_KEY),
  };

  return applySecurityHeaders(
    new Response(request.method === 'HEAD' ? null : JSON.stringify(payload), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    }),
    env,
  );
}

function handleRobotsTxt(request: Request, url: URL, env: Env): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed(env);
  }

  const prod = isProductionEnv(env);
  const siteUrl = normalizeSiteUrl(env.SITE_URL, url);
  const body = renderRobotsTxt(siteUrl, prod);

  return applySecurityHeaders(
    new Response(request.method === 'HEAD' ? null : body, {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': prod ? 'public, max-age=3600, s-maxage=3600' : 'no-store',
      },
    }),
    env,
  );
}

function handleApiRoute(url: URL, request: Request, env: Env): Response {
  console.log(
    JSON.stringify({
      event: 'api_route_not_found',
      method: request.method,
      path: url.pathname,
      env: env.APP_ENV || 'unknown',
    }),
  );

  return applySecurityHeaders(
    new Response(
      JSON.stringify({
        error: 'not_found',
        message: 'API route not found.',
      }),
      {
        status: 404,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      },
    ),
    env,
  );
}

function serviceUnavailableResponse(env: Env, contentType = 'text/plain; charset=utf-8'): Response {
  return applySecurityHeaders(
    new Response('Public tree content is temporarily unavailable.', {
      status: 503,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
        'Retry-After': '60',
      },
    }),
    env,
  );
}

function notFoundPersonResponse(request: Request, env: Env, isMarkdown: boolean): Response {
  const body = isMarkdown
    ? '# Not Found\n\nThis public ancestor record was not found.\n'
    : '<!doctype html><html lang="en"><head><meta charset="UTF-8" /><meta name="robots" content="noindex, nofollow" /><title>Not Found — My Family Tree</title></head><body><h1>Not Found</h1><p>This public ancestor record was not found.</p></body></html>';

  return applySecurityHeaders(
    new Response(request.method === 'HEAD' ? null : body, {
      status: 404,
      headers: {
        'Content-Type': isMarkdown ? 'text/markdown; charset=utf-8' : 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    }),
    env,
  );
}

async function serveWithEdgeCache(
  request: Request,
  cacheKeyUrl: string,
  env: Env,
  ctx: ExecutionContext,
  producer: () => Promise<Response>,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  const prod = isProductionEnv(env);
  const cache = prod ? getDefaultCache() : null;
  const cacheKey = new Request(cacheKeyUrl, { method: 'GET' });

  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const headers = new Headers(cached.headers);
      headers.set('X-Edge-Cache', 'HIT');
      if (extraHeaders) {
        for (const [k, v] of Object.entries(extraHeaders)) {
          headers.set(k, v);
        }
      }
      return applySecurityHeaders(
        new Response(request.method === 'HEAD' ? null : cached.body, {
          status: cached.status,
          statusText: cached.statusText,
          headers,
        }),
        env,
      );
    }
  }

  const fresh = await producer();
  const headers = new Headers(fresh.headers);
  const skipCache = headers.has('X-Skip-Edge-Cache');
  if (skipCache) {
    headers.delete('X-Skip-Edge-Cache');
  }
  if (prod && fresh.status === 200 && !skipCache) {
    headers.set('Cache-Control', EDGE_CACHE_CONTROL);
    headers.set('X-Edge-Cache', 'MISS');
  } else if (!prod) {
    headers.set('Cache-Control', 'no-store');
  }
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.set(k, v);
    }
  }

  const finalized = applySecurityHeaders(
    new Response(fresh.body, {
      status: fresh.status,
      statusText: fresh.statusText,
      headers,
    }),
    env,
  );

  if (cache && finalized.status === 200 && !skipCache) {
    const toStore = finalized.clone();
    ctx.waitUntil(
      cache.put(cacheKey, toStore).catch((err) => {
        console.error(
          JSON.stringify({
            event: 'edge_cache_put_failed',
            cacheKey: cacheKeyUrl,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }),
    );
  }

  if (request.method === 'HEAD') {
    return new Response(null, {
      status: finalized.status,
      statusText: finalized.statusText,
      headers: finalized.headers,
    });
  }

  return finalized;
}

async function loadPublicTreeOrNull(url: URL, env: Env): Promise<PublicTree | null> {
  try {
    return await fetchPublicTree(env);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'guest_tree_fetch_failed',
        path: url.pathname,
        env: env.APP_ENV || 'unknown',
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return null;
  }
}

function parsePersonRoute(pathname: string): { id: string; isMarkdown: boolean } | null {
  if (!pathname.startsWith('/person/')) return null;
  const rawSegment = pathname.slice('/person/'.length);
  if (!rawSegment || rawSegment.includes('/')) return null;

  const isMarkdown = rawSegment.endsWith('.md');
  const encodedId = isMarkdown ? rawSegment.slice(0, -3) : rawSegment;
  if (!encodedId) return null;

  try {
    const decoded = decodeURIComponent(encodedId).trim();
    return decoded ? { id: decoded, isMarkdown } : null;
  } catch {
    return null;
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const siteUrl = normalizeSiteUrl(env.SITE_URL, url);

    try {
      if (url.pathname === '/healthz') {
        return handleHealthz(request, env);
      }

      if (url.pathname === '/robots.txt') {
        return handleRobotsTxt(request, url, env);
      }

      if (url.pathname === '/sitemap.xml') {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return methodNotAllowed(env);
        }
        return serveWithEdgeCache(request, `${siteUrl}/sitemap.xml`, env, ctx, async () => {
          const tree = await loadPublicTreeOrNull(url, env);
          if (!tree) return serviceUnavailableResponse(env);
          return new Response(renderSitemapXml(tree, siteUrl), {
            status: 200,
            headers: { 'Content-Type': 'application/xml; charset=utf-8' },
          });
        });
      }

      if (url.pathname === '/llms.txt') {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return methodNotAllowed(env);
        }
        return serveWithEdgeCache(request, `${siteUrl}/llms.txt`, env, ctx, async () => {
          const tree = await loadPublicTreeOrNull(url, env);
          if (!tree) return serviceUnavailableResponse(env);
          return new Response(renderLlmsTxt(tree, siteUrl), {
            status: 200,
            headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
          });
        });
      }

      if (url.pathname === '/llms-full.txt') {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return methodNotAllowed(env);
        }
        return serveWithEdgeCache(request, `${siteUrl}/llms-full.txt`, env, ctx, async () => {
          const tree = await loadPublicTreeOrNull(url, env);
          if (!tree) return serviceUnavailableResponse(env);
          return new Response(renderLlmsFullTxt(tree, siteUrl), {
            status: 200,
            headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
          });
        });
      }

      if (url.pathname.startsWith('/person/')) {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return methodNotAllowed(env);
        }
        const parsed = parsePersonRoute(url.pathname);
        if (!parsed) {
          return notFoundPersonResponse(request, env, false);
        }
        const cacheUrl = parsed.isMarkdown
          ? `${siteUrl}/person/${encodeURIComponent(parsed.id)}.md`
          : `${siteUrl}/person/${encodeURIComponent(parsed.id)}`;

        return serveWithEdgeCache(request, cacheUrl, env, ctx, async () => {
          const tree = await loadPublicTreeOrNull(url, env);
          if (!tree) return serviceUnavailableResponse(env);
          const person = tree.deceased.get(parsed.id);
          if (!person) {
            return notFoundPersonResponse(request, env, parsed.isMarkdown);
          }
          const relatives = tree.relatives.get(person.id) ?? {
            parents: [],
            spouses: [],
            children: [],
          };

          if (parsed.isMarkdown) {
            return new Response(renderPersonMarkdown(person, relatives, siteUrl), {
              status: 200,
              headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
            });
          }

          return new Response(
            renderPersonHtml(person, relatives, siteUrl, isProductionEnv(env)),
            {
              status: 200,
              headers: { 'Content-Type': 'text/html; charset=utf-8' },
            },
          );
        });
      }

      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        return handleApiRoute(url, request, env);
      }

      if (
        url.pathname === '/' &&
        (request.method === 'GET' || request.method === 'HEAD') &&
        isBotUserAgent(request.headers.get('User-Agent'))
      ) {
        return serveWithEdgeCache(
          request,
          `${siteUrl}/?__bot=1`,
          env,
          ctx,
          async () => {
            const tree = await loadPublicTreeOrNull(url, env);
            if (!tree) {
              // Gracefully fall back to the SPA asset shell without caching the fallback as bot HTML.
              const fallback = await env.ASSETS.fetch(request);
              const fallbackHeaders = new Headers(fallback.headers);
              fallbackHeaders.set('X-Skip-Edge-Cache', '1');
              fallbackHeaders.set('Cache-Control', 'no-store');
              return new Response(fallback.body, {
                status: fallback.status,
                statusText: fallback.statusText,
                headers: fallbackHeaders,
              });
            }
            return new Response(renderHomeBotHtml(tree, siteUrl, isProductionEnv(env)), {
              status: 200,
              headers: { 'Content-Type': 'text/html; charset=utf-8' },
            });
          },
          { Vary: 'User-Agent' },
        );
      }

      const assetResponse = await env.ASSETS.fetch(request);
      return applySecurityHeaders(
        assetResponse,
        env,
        url.pathname === '/' ? { Vary: 'User-Agent' } : undefined,
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          event: 'worker_unhandled_error',
          method: request.method,
          path: url.pathname,
          env: env.APP_ENV || 'unknown',
          error: error instanceof Error ? error.message : String(error),
        }),
      );

      return applySecurityHeaders(
        new Response(JSON.stringify({ error: 'internal_server_error' }), {
          status: 500,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        }),
        env,
      );
    }
  },
} satisfies ExportedHandler<Env>;
