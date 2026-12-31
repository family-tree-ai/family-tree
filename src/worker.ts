/**
 * Cloudflare Worker entry point for My Family Tree (Workers with Static Assets).
 *
 * Responsibilities:
 * - Serves built Vite SPA static assets via `env.ASSETS.fetch(request)`.
 * - Exposes `/healthz` for deployment smoke tests and environment verification.
 * - Serves environment-aware `/robots.txt` (`Disallow: /` outside production).
 * - Establishes the `/api/*` and `/sitemap.xml` routing boundary ahead of future
 *   edge endpoints and bot/AI-bot public tree rendering (#6).
 * - Applies baseline security headers without buffering response bodies.
 */

function isProductionEnv(env: Env): boolean {
  return env.APP_ENV === 'production';
}

function applySecurityHeaders(response: Response, env: Env): Response {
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

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function handleHealthz(request: Request, env: Env): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(JSON.stringify({ error: 'method_not_allowed' }), {
      status: 405,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Allow: 'GET, HEAD',
        'Cache-Control': 'no-store',
      },
    });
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

function handleRobotsTxt(request: Request, env: Env): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', {
      status: 405,
      headers: { Allow: 'GET, HEAD' },
    });
  }

  const body = isProductionEnv(env)
    ? 'User-agent: *\nAllow: /\nDisallow: /api/\n'
    : 'User-agent: *\nDisallow: /\n';

  return applySecurityHeaders(
    new Response(request.method === 'HEAD' ? null : body, {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': isProductionEnv(env) ? 'public, max-age=3600' : 'no-store',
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

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    try {
      if (url.pathname === '/healthz') {
        return handleHealthz(request, env);
      }

      if (url.pathname === '/robots.txt') {
        return handleRobotsTxt(request, env);
      }

      if (url.pathname === '/sitemap.xml') {
        // Reserved for future public-tree sitemap generation (#6).
        return applySecurityHeaders(
          new Response('Sitemap not enabled yet.', {
            status: 404,
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'Cache-Control': 'no-store',
            },
          }),
          env,
        );
      }

      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        return handleApiRoute(url, request, env);
      }

      const assetResponse = await env.ASSETS.fetch(request);
      return applySecurityHeaders(assetResponse, env);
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
