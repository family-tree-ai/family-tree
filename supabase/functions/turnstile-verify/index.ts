// Supabase Edge Function: Canonical Cloudflare Turnstile Siteverify (Issue #36)
// Validates single-use Turnstile tokens server-side before sensitive auth,
// invite-join, and GEDCOM import actions. Fails closed on any network/API error.

const ALLOWED_ACTIONS = new Set(['signup', 'magic_link', 'invite_join', 'gedcom_import']);

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (req.method !== 'POST') {
    return json({ success: false, error: 'Method not allowed' }, 405);
  }

  const secret = Deno.env.get('TURNSTILE_SECRET') ?? '';
  const expectedHostnames = new Set(
    (Deno.env.get('TURNSTILE_HOSTNAMES') ?? '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  );

  if (!secret || expectedHostnames.size === 0) {
    return json({ success: false, error: 'TURNSTILE_NOT_CONFIGURED' }, 503);
  }

  const body = (await req.json().catch(() => ({}))) as {
    token?: unknown;
    action?: unknown;
  };

  const token = body.token;
  const expectedAction = typeof body.action === 'string' ? body.action.trim() : '';

  if (
    typeof token !== 'string' ||
    token.length === 0 ||
    token.length > 2048 ||
    !ALLOWED_ACTIONS.has(expectedAction)
  ) {
    return json({ success: false, error: 'TURNSTILE_FAILED' }, 403);
  }

  const clientIp =
    req.headers.get('cf-connecting-ip') ??
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    '';

  let result: {
    success?: boolean;
    action?: string;
    hostname?: string;
    'error-codes'?: string[];
  };

  try {
    const params = new URLSearchParams({
      secret,
      response: token,
      ...(clientIp ? { remoteip: clientIp } : {}),
    });

    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(10_000),
      body: params,
    });
    if (!r.ok) throw new Error(`siteverify ${r.status}`);
    result = (await r.json()) as typeof result;
  } catch {
    // Fail closed on network, timeout, non-2xx, or malformed JSON responses
    return json({ success: false, error: 'TURNSTILE_FAILED' }, 403);
  }

  const hostname = (result.hostname ?? '').toLowerCase();
  if (
    result.success !== true ||
    result.action !== expectedAction ||
    !expectedHostnames.has(hostname)
  ) {
    return json({ success: false, error: 'TURNSTILE_FAILED' }, 403);
  }

  return json({ success: true, action: expectedAction }, 200);
});
