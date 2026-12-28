// Supabase Edge Function: Nightly Cross-Tree Connection Finder (Issue #28)
//
// Runs nightly (via cron / GitHub Actions) to:
// 1. Load STRICTLY DECEASED individuals across all non-suspended trees via
//    `list_deceased_for_matching` (living individuals are never queried or sent to AI).
// 2. Compare across trees using multi-script transliteration (Latin, Hebrew, Arabic, Cyrillic),
//    phonetic blocking keys, birth/death dates, places, and deceased spouse/parent/child names.
// 3. Submit close-call matches (55-79% score) to the Claude Haiku Batch API using the
//    active `connection_verifier` prompt from `ai_prompt_templates` (when ANTHROPIC_API_KEY is set).
// 4. Upsert verified candidates into `tree_connections` (never overwriting user decisions).
// 5. Deliver queued owner email notifications (`connection_notifications`) via Resend
//    when `RESEND_API_KEY` is configured (respecting `profiles.notification_prefs.connection_match`).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

interface MatchablePerson {
  tree_id: string;
  tree_name: string;
  person_id: string;
  firstName: string;
  lastName: string;
  firstNameHe?: string | null;
  lastNameHe?: string | null;
  marriedName?: string | null;
  marriedNameHe?: string | null;
  nativeLang?: string | null;
  sex?: string | null;
  deceased: boolean;
  birthDate?: string | null;
  birthPlace?: string | null;
  deathDate?: string | null;
  deathPlace?: string | null;
  spouses?: string[];
  children?: string[];
  parents?: string[];
}

interface MatchReason {
  kind: 'match' | 'difference';
  attribute: string;
  detail: string;
  weight: number;
}

interface MatchCandidate {
  source: MatchablePerson;
  target: MatchablePerson;
  score: number;
  needsAiVerification: boolean;
  reasons: MatchReason[];
  sharedKeys: string[];
}

const HEBREW_MAP: Record<string, string> = {
  'א': '', 'ב': 'b', 'ג': 'g', 'ד': 'd', 'ה': 'h', 'ו': 'v', 'ז': 'z', 'ח': 'kh',
  'ט': 't', 'י': 'y', 'כ': 'k', 'ך': 'k', 'ל': 'l', 'מ': 'm', 'ם': 'm', 'נ': 'n',
  'ן': 'n', 'ס': 's', 'ע': '', 'פ': 'p', 'ף': 'f', 'צ': 'ts', 'ץ': 'ts', 'ק': 'k',
  'ר': 'r', 'ש': 'sh', 'ת': 't',
};

const ARABIC_MAP: Record<string, string> = {
  'ا': 'a', 'أ': 'a', 'إ': 'i', 'آ': 'a', 'ب': 'b', 'ت': 't', 'ث': 'th', 'ج': 'j',
  'ح': 'h', 'خ': 'kh', 'د': 'd', 'ذ': 'dh', 'ر': 'r', 'ز': 'z', 'س': 's', 'ش': 'sh',
  'ص': 's', 'ض': 'd', 'ط': 't', 'ظ': 'z', 'ع': '', 'غ': 'gh', 'ف': 'f', 'ق': 'k',
  'ك': 'k', 'ل': 'l', 'م': 'm', 'ن': 'n', 'ه': 'h', 'ة': 'a', 'و': 'w', 'ي': 'y',
  'ى': 'a', 'ئ': 'y', 'ؤ': 'w',
};

const CYRILLIC_MAP: Record<string, string> = {
  'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'д': 'd', 'е': 'e', 'ё': 'e', 'ж': 'zh',
  'з': 'z', 'и': 'i', 'й': 'y', 'к': 'k', 'л': 'l', 'м': 'm', 'н': 'n', 'о': 'o',
  'п': 'p', 'р': 'r', 'с': 's', 'т': 't', 'у': 'u', 'ф': 'f', 'х': 'kh', 'ц': 'ts',
  'ч': 'ch', 'ш': 'sh', 'щ': 'shch', 'ъ': '', 'ы': 'y', 'ь': '', 'э': 'e', 'ю': 'yu',
  'я': 'ya', 'і': 'i', 'ї': 'yi', 'є': 'ye', 'ґ': 'g',
};

function transliterateToLatin(input: string | null | undefined): string {
  if (!input) return '';
  const stripped = input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f\u0591-\u05c7\u064b-\u065f\u0670]/g, '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/æ/g, 'ae')
    .replace(/œ/g, 'oe')
    .replace(/ø/g, 'o')
    .replace(/ł/g, 'l')
    .replace(/đ/g, 'd');

  let out = '';
  for (const ch of stripped) {
    if (ch in HEBREW_MAP) out += HEBREW_MAP[ch];
    else if (ch in ARABIC_MAP) out += ARABIC_MAP[ch];
    else if (ch in CYRILLIC_MAP) out += CYRILLIC_MAP[ch];
    else if (/[a-z0-9\s]/.test(ch)) out += ch;
    else out += ' ';
  }
  return out.replace(/\s+/g, ' ').trim();
}

function phoneticKey(input: string | null | undefined): string {
  const lat = transliterateToLatin(input);
  if (!lat) return '';
  return lat
    .split(' ')
    .filter(Boolean)
    .map((word) => {
      let w = word
        .replace(/shch|sch|sh/g, 's')
        .replace(/ch|kh|gh/g, 'h')
        .replace(/ph/g, 'f')
        .replace(/tz|ts|cz|cs/g, 's')
        .replace(/ck|qu/g, 'k')
        .replace(/zh/g, 'z')
        .replace(/[cq]/g, 'k')
        .replace(/[vw]/g, 'v')
        .replace(/[bp]/g, 'b')
        .replace(/[dt]/g, 't')
        .replace(/[jy]/g, 'i')
        .replace(/z/g, 's')
        .replace(/x/g, 'ks');
      if (w.length > 2 && w.startsWith('h')) w = w.slice(1);
      w = w.replace(/[aeiou]/g, '');
      w = w.replace(/(.)\1+/g, '$1');
      return w;
    })
    .filter(Boolean)
    .join('');
}

function extractYear(dateStr: string | null | undefined): number | null {
  if (!dateStr) return null;
  const m = String(dateStr).match(/\b(1[0-9]{3}|20[0-2][0-9])\b/);
  return m ? Number(m[1]) : null;
}

function variants(items: (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const item of items) {
    const lat = transliterateToLatin(item);
    if (lat) out.add(lat);
  }
  return [...out];
}

function placeTokens(place: string | null | undefined): Set<string> {
  const lat = transliterateToLatin(place);
  if (!lat) return new Set();
  return new Set(lat.split(' ').filter((tok) => tok.length >= 3));
}

function listPhoneticSet(names?: string[]): Set<string> {
  const out = new Set<string>();
  for (const n of names ?? []) {
    for (const tok of transliterateToLatin(n).split(' ')) {
      const pk = phoneticKey(tok);
      if (pk.length >= 2) out.add(pk);
    }
  }
  return out;
}

function blockingKeys(p: MatchablePerson): string[] {
  if (p.deceased !== true) return [];
  const keys = new Set<string>();
  const fks = variants([p.firstName, p.firstNameHe]).map((v) => phoneticKey(v.split(' ')[0])).filter((k) => k.length >= 2);
  const lks = variants([p.lastName, p.lastNameHe, p.marriedName, p.marriedNameHe]).map(phoneticKey).filter((k) => k.length >= 2);
  const by = extractYear(p.birthDate);
  const decade = by ? String(Math.floor(by / 10) * 10) : null;
  for (const lk of lks) {
    for (const fk of fks) keys.add(`fl:${fk}:${lk}`);
    if (decade) keys.add(`ld:${lk}:${decade}`);
  }
  if (lks.length === 0 && decade) {
    for (const fk of fks) keys.add(`fd:${fk}:${decade}`);
  }
  return [...keys];
}

function scorePair(source: MatchablePerson, target: MatchablePerson): MatchCandidate | null {
  if (source.deceased !== true || target.deceased !== true) return null;
  if (source.tree_id === target.tree_id) return null;
  if (source.sex && target.sex && source.sex !== 'U' && target.sex !== 'U' && source.sex !== target.sex) return null;

  const reasons: MatchReason[] = [];
  let score = 0;

  const sf = variants([source.firstName, source.firstNameHe]);
  const tf = variants([target.firstName, target.firstNameHe]);
  const exactF = sf.some((a) => tf.includes(a));
  const pkF = new Set(sf.map((v) => phoneticKey(v.split(' ')[0])).filter(Boolean));
  const phoneticF = tf.some((v) => pkF.has(phoneticKey(v.split(' ')[0])));
  if (exactF) {
    score += 25;
    reasons.push({ kind: 'match', attribute: 'name', detail: `Given name matches (${source.firstName || source.firstNameHe})`, weight: 25 });
  } else if (phoneticF) {
    score += 20;
    reasons.push({ kind: 'match', attribute: 'name', detail: `Given name matches phonetically (${source.firstName || source.firstNameHe} ~ ${target.firstName || target.firstNameHe})`, weight: 20 });
  } else {
    score -= 15;
    reasons.push({ kind: 'difference', attribute: 'name', detail: `Given names differ (${source.firstName || '?'} vs ${target.firstName || '?'})`, weight: -15 });
  }

  const sl = variants([source.lastName, source.lastNameHe, source.marriedName, source.marriedNameHe]);
  const tl = variants([target.lastName, target.lastNameHe, target.marriedName, target.marriedNameHe]);
  const exactL = sl.some((a) => tl.includes(a));
  const pkL = new Set(sl.map(phoneticKey).filter(Boolean));
  const phoneticL = tl.some((v) => pkL.has(phoneticKey(v)));
  if (exactL) {
    score += 25;
    reasons.push({ kind: 'match', attribute: 'name', detail: `Surname matches (${source.lastName || source.lastNameHe})`, weight: 25 });
  } else if (phoneticL) {
    score += 20;
    reasons.push({ kind: 'match', attribute: 'name', detail: `Surname matches phonetically (${source.lastName || source.lastNameHe} ~ ${target.lastName || target.lastNameHe})`, weight: 20 });
  } else if (sl.length > 0 && tl.length > 0) {
    score -= 15;
    reasons.push({ kind: 'difference', attribute: 'name', detail: `Surnames differ (${source.lastName || '?'} vs ${target.lastName || '?'})`, weight: -15 });
  }

  const b1 = extractYear(source.birthDate);
  const b2 = extractYear(target.birthDate);
  if (b1 && b2) {
    const diff = Math.abs(b1 - b2);
    if (diff === 0) { score += 18; reasons.push({ kind: 'match', attribute: 'birthDate', detail: `Same birth year (${b1})`, weight: 18 }); }
    else if (diff <= 2) { score += 13; reasons.push({ kind: 'match', attribute: 'birthDate', detail: `Birth years within ${diff} yr (${b1} vs ${b2})`, weight: 13 }); }
    else if (diff <= 5) { score += 5; reasons.push({ kind: 'difference', attribute: 'birthDate', detail: `Birth years ${diff} years apart (${b1} vs ${b2})`, weight: 5 }); }
    else { score -= 20; reasons.push({ kind: 'difference', attribute: 'birthDate', detail: `Birth years differ significantly (${b1} vs ${b2})`, weight: -20 }); }
  }

  const d1 = extractYear(source.deathDate);
  const d2 = extractYear(target.deathDate);
  if (d1 && d2) {
    const diff = Math.abs(d1 - d2);
    if (diff === 0) { score += 12; reasons.push({ kind: 'match', attribute: 'deathDate', detail: `Same death year (${d1})`, weight: 12 }); }
    else if (diff <= 2) { score += 8; reasons.push({ kind: 'match', attribute: 'deathDate', detail: `Death years within ${diff} yr (${d1} vs ${d2})`, weight: 8 }); }
    else if (diff > 5) { score -= 15; reasons.push({ kind: 'difference', attribute: 'deathDate', detail: `Death years differ (${d1} vs ${d2})`, weight: -15 }); }
  }

  const sp = new Set([...placeTokens(source.birthPlace), ...placeTokens(source.deathPlace)]);
  const tp = new Set([...placeTokens(target.birthPlace), ...placeTokens(target.deathPlace)]);
  const sharedP = [...sp].filter((x) => tp.has(x));
  if (sharedP.length > 0) {
    const pts = Math.min(10, 6 + sharedP.length * 2);
    score += pts;
    reasons.push({ kind: 'match', attribute: 'place', detail: `Shared location (${sharedP.slice(0, 3).join(', ')})`, weight: pts });
  }

  const ss = listPhoneticSet(source.spouses);
  const ts = listPhoneticSet(target.spouses);
  if ([...ss].some((k) => ts.has(k))) {
    score += 10;
    reasons.push({ kind: 'match', attribute: 'spouse', detail: `Matching deceased spouse`, weight: 10 });
  }

  const sc = listPhoneticSet(source.children);
  const tc = listPhoneticSet(target.children);
  const sharedC = [...sc].filter((k) => tc.has(k));
  if (sharedC.length > 0) {
    const pts = Math.min(8, sharedC.length * 4);
    score += pts;
    reasons.push({ kind: 'match', attribute: 'children', detail: `${sharedC.length} matching deceased child name(s)`, weight: pts });
  }

  const spr = listPhoneticSet(source.parents);
  const tpr = listPhoneticSet(target.parents);
  const sharedPr = [...spr].filter((k) => tpr.has(k));
  if (sharedPr.length > 0) {
    const pts = Math.min(8, sharedPr.length * 4);
    score += pts;
    reasons.push({ kind: 'match', attribute: 'parents', detail: `${sharedPr.length} matching deceased parent name(s)`, weight: pts });
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const srcKeys = new Set(blockingKeys(source));
  const sharedKeys = blockingKeys(target).filter((k) => srcKeys.has(k));
  return {
    source,
    target,
    score: clamped,
    needsAiVerification: clamped >= 55 && clamped < 80,
    reasons,
    sharedKeys,
  };
}

/** Submits close-call deceased ancestor pairs to Anthropic Claude Haiku Batch API. */
async function submitHaikuBatch(
  apiKey: string,
  promptTemplate: string,
  closeCalls: MatchCandidate[],
): Promise<{ batchId: string; submitted: number } | null> {
  if (closeCalls.length === 0) return null;
  const requests = closeCalls.slice(0, 100).map((c, idx) => {
    const prompt = promptTemplate
      .replace('{{source_person}}', JSON.stringify(c.source))
      .replace('{{target_person}}', JSON.stringify(c.target));
    return {
      custom_id: `pair_${idx}_${c.source.tree_id.slice(0, 8)}_${c.source.person_id}`,
      params: {
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 300,
        messages: [
          {
            role: 'user',
            content: `${prompt}\n\nReturn strict JSON only: {"same_person": boolean, "confidence": number (0-100), "reason": string}.`,
          },
        ],
      },
    };
  });

  const res = await fetch('https://api.anthropic.com/v1/messages/batches', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({ requests }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Anthropic Batch API error (${res.status}): ${errText.slice(0, 200)}`);
  }
  const body = (await res.json()) as { id: string };
  return { batchId: body.id, submitted: requests.length };
}

/** Dispatches queued email notifications via Resend API when RESEND_API_KEY is configured. */
async function dispatchNotifications(
  admin: ReturnType<typeof createClient>,
  resendApiKey: string | undefined,
  fromEmail: string,
  appUrl: string,
): Promise<{ sent: number; skipped: number; failed: number }> {
  const { data, error } = await admin.rpc('claim_pending_connection_notifications', { p_limit: 50 });
  if (error) throw new Error(`claim_pending_connection_notifications failed: ${error.message}`);
  const rows = (data as {
    id: string;
    recipient_email: string;
    tree_name: string;
    kind: string;
    match_score: number | null;
  }[]) ?? [];

  let sent = 0;
  let skipped = 0;
  let failed = 0;

  for (const row of rows) {
    if (!resendApiKey) {
      await admin.rpc('mark_connection_notification', {
        p_id: row.id,
        p_status: 'skipped',
        p_error: 'RESEND_API_KEY not configured',
      });
      skipped++;
      continue;
    }

    const subject =
      row.kind === 'consent_requested'
        ? `My Family Tree: A family wants to connect with "${row.tree_name}"`
        : row.kind === 'linked'
          ? `My Family Tree: Your tree "${row.tree_name}" is now connected!`
          : row.kind === 'disconnected'
            ? `My Family Tree: A cross-tree connection was disconnected`
            : `My Family Tree: Possible shared ancestor found for "${row.tree_name}"`;

    const html = `<p>Hello,</p>
      <p>There is a cross-tree connection update for <strong>${row.tree_name}</strong>${row.match_score ? ` (${Math.round(row.match_score)}% match confidence)` : ''}.</p>
      <p>Only deceased ancestors are ever compared or shared across trees, and nothing is linked until both tree owners explicitly agree.</p>
      <p><a href="${appUrl}">Open My Family Tree to review</a></p>`;

    try {
      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${resendApiKey}`,
        },
        body: JSON.stringify({ from: fromEmail, to: [row.recipient_email], subject, html }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!resp.ok) {
        const msg = await resp.text().catch(() => `HTTP ${resp.status}`);
        await admin.rpc('mark_connection_notification', { p_id: row.id, p_status: 'failed', p_error: msg.slice(0, 200) });
        failed++;
      } else {
        await admin.rpc('mark_connection_notification', { p_id: row.id, p_status: 'sent' });
        sent++;
      }
    } catch (e) {
      await admin.rpc('mark_connection_notification', {
        p_id: row.id,
        p_status: 'failed',
        p_error: e instanceof Error ? e.message.slice(0, 200) : String(e).slice(0, 200),
      });
      failed++;
    }
  }

  return { sent, skipped, failed };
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
  const payload = (await req.json().catch(() => ({}))) as {
    action?: 'scan' | 'notify';
    limit?: number;
    min_score?: number;
  };
  const resendKey = Deno.env.get('RESEND_API_KEY');
  const fromEmail = Deno.env.get('NOTIFICATION_FROM_EMAIL') ?? 'My Family Tree <notifications@myfamilytree.app>';
  const appUrl = Deno.env.get('APP_PUBLIC_URL') ?? 'https://family-tree-ai.github.io/family-tree/';

  try {
    if (payload.action === 'notify') {
      const notifyStats = await dispatchNotifications(admin, resendKey, fromEmail, appUrl);
      return new Response(JSON.stringify({ ok: true, notifications: notifyStats }), { status: 200 });
    }

    // 1. Load STRICTLY DECEASED people across all non-suspended trees
    const { data: deceasedRows, error: listErr } = await admin.rpc('list_deceased_for_matching', {
      p_limit: payload.limit ?? 5000,
    });
    if (listErr) throw new Error(`list_deceased_for_matching failed: ${listErr.message}`);

    const people = ((deceasedRows as MatchablePerson[]) ?? []).filter((p) => p.deceased === true);
    const minScore = payload.min_score ?? 60;

    // 2. Phonetic blocking + scoring
    const buckets = new Map<string, MatchablePerson[]>();
    for (const p of people) {
      for (const k of blockingKeys(p)) {
        const list = buckets.get(k) ?? [];
        list.push(p);
        buckets.set(k, list);
      }
    }

    const seen = new Set<string>();
    const candidates: MatchCandidate[] = [];
    for (const bucket of buckets.values()) {
      if (bucket.length < 2) continue;
      for (let i = 0; i < bucket.length; i++) {
        for (let j = i + 1; j < bucket.length; j++) {
          const a = bucket[i];
          const b = bucket[j];
          if (a.tree_id === b.tree_id) continue;
          const [first, second] = a.tree_id < b.tree_id ? [a, b] : [b, a];
          const pairKey = `${first.tree_id}:${first.person_id}|${second.tree_id}:${second.person_id}`;
          if (seen.has(pairKey)) continue;
          seen.add(pairKey);
          const match = scorePair(first, second);
          if (match && match.score >= 55) candidates.push(match);
        }
      }
    }

    // 3. Optional Claude Haiku Batch API verification for close calls (55-79%)
    let batchResult: { batchId: string; submitted: number } | null = null;
    const closeCalls = candidates.filter((c) => c.needsAiVerification);
    const anthropicKey = Deno.env.get('ANTHROPIC_API_KEY');
    if (anthropicKey && closeCalls.length > 0) {
      const { data: tpl } = await admin
        .from('ai_prompt_templates')
        .select('body')
        .eq('stage', 'connection_verifier')
        .eq('is_active', true)
        .order('provider', { ascending: true })
        .limit(1)
        .maybeSingle();
      const promptBody =
        tpl?.body ??
        'Compare two deceased ancestor records across separate trees: {{source_person}} and {{target_person}}. Assess whether they represent the same historical individual. PRIVACY RULE: Only deceased individuals may be matched; immediately reject if either person may be living.';
      batchResult = await submitHaikuBatch(anthropicKey, promptBody, closeCalls).catch((e) => {
        console.error('Haiku Batch submission failed:', e);
        return null;
      });
    }

    // 4. Upsert candidates meeting threshold into tree_connections
    let upserted = 0;
    for (const c of candidates.filter((x) => x.score >= minScore)) {
      const { error: upErr } = await admin.rpc('upsert_connection_candidate', {
        p_source_tree_id: c.source.tree_id,
        p_source_person_id: c.source.person_id,
        p_target_tree_id: c.target.tree_id,
        p_target_person_id: c.target.person_id,
        p_match_score: c.score,
        p_match_details: {
          reasons: c.reasons,
          sharedKeys: c.sharedKeys,
          needsAiVerification: c.needsAiVerification,
          batchId: batchResult?.batchId ?? null,
        },
        p_ai_verified: false,
        p_ai_verdict: null,
      });
      if (!upErr) upserted++;
    }

    // 5. Deliver queued owner email notifications
    const notifyStats = await dispatchNotifications(admin, resendKey, fromEmail, appUrl);

    return new Response(
      JSON.stringify({
        ok: true,
        deceased_scanned: people.length,
        candidates_found: candidates.length,
        candidates_upserted: upserted,
        haiku_batch: batchResult,
        notifications: notifyStats,
      }),
      { status: 200 },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await admin
      .rpc('record_worker_alert', {
        p_job_type: 'connection_matcher',
        p_job_id: null,
        p_tree_id: null,
        p_severity: 'error',
        p_code: 'connection_finder_failed',
        p_message: message.slice(0, 400),
        p_metadata: {},
      })
      .catch(() => {});
    return new Response(JSON.stringify({ ok: false, error: message }), { status: 500 });
  }
});
