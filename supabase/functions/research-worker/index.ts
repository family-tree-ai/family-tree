// Supabase Edge Function: Cloud AI Research Worker (Issue #26)
// Processes queued `research_runs` using the runner's own Vault-encrypted
// Anthropic (Claude) or OpenAI (GPT) API key, enforces living-people privacy
// filtering, and stores results as private `research_proposals`.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

interface RunRow {
  id: string;
  tree_id: string;
  created_by: string;
  person_id: string | null;
  provider: 'anthropic' | 'openai' | 'gemini';
  scope: 'person' | 'branch' | 'tree';
  status: string;
  prompt_version_id: string | null;
  activity_log: { at: string; message: string }[];
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceKey) {
    return new Response(JSON.stringify({ error: 'Worker env not configured' }), { status: 500 });
  }

  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  const { run_id } = (await req.json().catch(() => ({}))) as { run_id?: string };
  if (!run_id) {
    return new Response(JSON.stringify({ error: 'run_id is required' }), { status: 400 });
  }

  const { data: run, error: runErr } = await admin
    .from('research_runs')
    .select('*')
    .eq('id', run_id)
    .single<RunRow>();

  if (runErr || !run) {
    return new Response(JSON.stringify({ error: 'Research run not found' }), { status: 404 });
  }
  if (run.status !== 'queued') {
    return new Response(JSON.stringify({ status: run.status, skipped: true }), { status: 200 });
  }

  const appendLog = async (message: string, patch: Record<string, unknown> = {}) => {
    const nextLog = [...(run.activity_log ?? []), { at: new Date().toISOString(), message }];
    run.activity_log = nextLog;
    await admin.from('research_runs').update({ activity_log: nextLog, ...patch }).eq('id', run.id);
  };

  try {
    await appendLog(`Starting ${run.provider} research worker`, {
      status: 'running',
      started_at: new Date().toISOString(),
      progress_pct: 15,
    });

    // Load deceased-only targets for the tree (IRON PRIVACY GUARDRAIL: never research living individuals)
    const { data: peopleRows } = await admin
      .from('people')
      .select('id, data')
      .eq('tree_id', run.tree_id);

    const deceased = (peopleRows ?? []).filter((r) => Boolean((r.data as { deceased?: boolean })?.deceased));
    const scoped = run.scope === 'person' && run.person_id
      ? deceased.filter((r) => r.id === run.person_id)
      : deceased.slice(0, 10);

    if (scoped.length === 0) {
      await appendLog('No eligible deceased ancestors found in scope (living individuals are strictly excluded).', {
        status: 'completed',
        progress_pct: 100,
        completed_at: new Date().toISOString(),
      });
      return new Response(JSON.stringify({ status: 'completed', proposals: 0 }), { status: 200 });
    }

    // Load active prompt template (fallback to built-in default)
    let promptBody =
      'Research deceased ancestor {{person_name}} (born {{birth_date}}, {{birth_place}}). Return JSON array of sourced proposals. Never research living individuals.';
    if (run.prompt_version_id) {
      const { data: tpl } = await admin
        .from('ai_prompt_templates')
        .select('body')
        .eq('id', run.prompt_version_id)
        .maybeSingle();
      if (tpl?.body) promptBody = tpl.body;
    }

    // Decrypt ONLY the runner's own Vault secret server-side
    const { data: keyMeta } = await admin
      .from('user_api_keys')
      .select('vault_secret_id')
      .eq('user_id', run.created_by)
      .eq('provider', run.provider)
      .maybeSingle();

    if (!keyMeta?.vault_secret_id) {
      throw new Error(`No Vault API key found for provider ${run.provider}`);
    }

    const { data: secretRow } = await admin
      .schema('vault')
      .from('decrypted_secrets')
      .select('decrypted_secret')
      .eq('id', keyMeta.vault_secret_id)
      .single();

    const apiKey = secretRow?.decrypted_secret as string | undefined;
    if (!apiKey) throw new Error('Vault secret could not be decrypted');

    let createdProposals = 0;
    for (let i = 0; i < scoped.length; i++) {
      // Check for user/admin cancellation before each provider call
      const { data: fresh } = await admin.from('research_runs').select('status').eq('id', run.id).single();
      if (fresh?.status === 'cancelled') {
        return new Response(JSON.stringify({ status: 'cancelled', proposals: createdProposals }), { status: 200 });
      }

      const p = scoped[i].data as { id: string; firstName?: string; lastName?: string; birth?: { date?: string; place?: string } };
      const fullName = `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim() || p.id;
      const renderedPrompt = promptBody
        .replaceAll('{{person_name}}', fullName)
        .replaceAll('{{birth_date}}', p.birth?.date ?? 'unknown')
        .replaceAll('{{birth_place}}', p.birth?.place ?? 'unknown');

      await appendLog(`Researching deceased ancestor ${i + 1}/${scoped.length} via ${run.provider}`, {
        progress_pct: Math.min(90, 20 + Math.round(((i + 1) / scoped.length) * 65)),
      });

      const proposals =
        run.provider === 'anthropic'
          ? await callAnthropic(apiKey, renderedPrompt)
          : run.provider === 'openai'
            ? await callOpenAI(apiKey, renderedPrompt)
            : run.provider === 'gemini'
              ? await callGemini(apiKey, renderedPrompt)
              : [];

      for (const item of proposals) {
        await admin.from('research_proposals').insert({
          run_id: run.id,
          tree_id: run.tree_id,
          created_by: run.created_by,
          person_id: p.id,
          confidence_score: Math.max(0, Math.min(100, Math.round(item.confidence ?? 65))),
          proposal: item,
          status: 'draft',
        });
        createdProposals++;
      }
    }

    await appendLog(`Completed with ${createdProposals} private proposal(s).`, {
      status: 'completed',
      progress_pct: 100,
      completed_at: new Date().toISOString(),
    });

    return new Response(JSON.stringify({ status: 'completed', proposals: createdProposals }), { status: 200 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await appendLog(`Error: ${msg}`, {
      status: 'failed',
      error_message: msg,
      completed_at: new Date().toISOString(),
    });
    return new Response(JSON.stringify({ error: msg }), { status: 500 });
  }
});

interface RawProposal {
  summary: string;
  sourceTitle?: string;
  sourceUrl?: string;
  sourceQuote?: string;
  confidence?: number;
  change?: { people: Record<string, unknown>; unions: Record<string, unknown> };
}

function parseProposalsJson(text: string): RawProposal[] {
  const match = text.match(/\[[\s\S]*\]/);
  if (!match) return [];
  try {
    const parsed = JSON.parse(match[0]);
    return Array.isArray(parsed) ? parsed.filter((x) => x && typeof x.summary === 'string') : [];
  } catch {
    return [];
  }
}

async function callAnthropic(apiKey: string, prompt: string): Promise<RawProposal[]> {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!res.ok) throw new Error(`Anthropic API returned ${res.status}`);
  const body = (await res.json()) as { content?: { text?: string }[] };
  const text = (body.content ?? []).map((c) => c.text ?? '').join('\n');
  return parseProposalsJson(text);
}

async function callOpenAI(apiKey: string, prompt: string): Promise<RawProposal[]> {
  const res = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      input: prompt,
    }),
  });
  if (!res.ok) throw new Error(`OpenAI API returned ${res.status}`);
  const body = (await res.json()) as { output_text?: string };
  return parseProposalsJson(body.output_text ?? '');
}

async function callGemini(apiKey: string, prompt: string): Promise<RawProposal[]> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      tools: [{ google_search: {} }],
    }),
  });
  if (!res.ok) throw new Error(`Gemini API returned ${res.status}`);
  const body = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  };
  const text = (body.candidates ?? [])
    .flatMap((c) => c.content?.parts ?? [])
    .map((p) => p.text ?? '')
    .join('\n');
  return parseProposalsJson(text);
}
