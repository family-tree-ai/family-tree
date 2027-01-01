// Supabase Edge Function: AI File Upload & Smart Proposal Analyzer (Issue #86)
//
// Core Principle — Propose Only, User Always Decides:
//   - Reads staged files from private `upload_staging` bucket (never modifies `people`,
//     `unions`, or permanent `photos` Storage during analysis).
//   - Builds a strictly privacy-filtered tree context summary (living individuals:
//     names, sex, and family links ONLY — zero birth dates, bios, facts, or docs).
//   - Decrypts ONLY the requesting user's own Vault BYOK API key server-side.
//   - Supports Anthropic (Claude), OpenAI (GPT), and Google Gemini vision/document APIs.
//   - Moves accepted files from private `upload_staging` to permanent `photos` Storage
//     only when explicitly requested via `action: 'promote'` after user confirmation.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  createAiCallLog,
  estimateAiCallCostUsd,
  modelForProvider,
  providerDisplayName,
  sanitizeAiCallError,
  updateAiCallLog,
} from '../_shared/aiCallLog.ts';

interface PersonRow {
  id: string;
  data: {
    firstName?: string;
    lastName?: string;
    firstNameHe?: string;
    lastNameHe?: string;
    marriedName?: string;
    marriedNameHe?: string;
    sex?: string;
    deceased?: boolean;
    photo?: string;
    birth?: { date?: string; place?: string };
    death?: { date?: string; place?: string };
    burial?: { date?: string; place?: string };
  };
}

interface UnionRow {
  id: string;
  data: {
    partners?: string[];
    children?: string[];
    kind?: string;
    marriage?: { date?: string; place?: string };
  };
}

interface StagedFileRow {
  id: string;
  session_id: string;
  tree_id: string;
  created_by: string;
  storage_path: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  status: string;
}

interface ExtractedClues {
  documentType: string;
  summary: string;
  ocrExcerpt: string;
  names: string[];
  dates: string[];
  places: string[];
  relationships: string[];
}

interface RawAiProposal {
  proposalKind: 'attach_document' | 'set_portrait' | 'attach_multi' | 'field_update' | 'new_person';
  targetPersonIds: string[];
  confidenceScore: number;
  title: string;
  reasoning: string;
  payload: Record<string, unknown>;
}

interface AiAnalysisResult {
  extractedClues: ExtractedClues;
  proposals: RawAiProposal[];
  inputTokens?: number;
  outputTokens?: number;
}

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
};

const MAX_INLINE_FILE_BYTES = 12 * 1024 * 1024;
const PROVIDER_TIMEOUT_MS = 55_000;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...CORS_HEADERS },
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceKey) {
    return jsonResponse({ error: 'Worker env not configured' }, 500);
  }

  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  const body = (await req.json().catch(() => ({}))) as {
    action?: 'analyze' | 'promote' | 'purge_expired';
    session_id?: string;
    file_ids?: string[];
    ui_lang?: string;
    promotions?: { file_id: string; target_person_id: string; kind: 'photo' | 'doc' }[];
  };

  // Mode 1: Scheduled purge of expired staging files (service-role / cron secret only)
  if (body.action === 'purge_expired') {
    const cronSecret = Deno.env.get('CRON_SECRET');
    const authHeader = req.headers.get('authorization') ?? '';
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    const isService = token === serviceKey || (cronSecret && token === cronSecret);
    if (!isService) {
      return jsonResponse({ error: 'Unauthorized' }, 401);
    }
    const { data, error } = await admin.rpc('purge_expired_upload_staging');
    if (error) return jsonResponse({ error: error.message }, 500);
    const res = (data ?? { expired_sessions: 0, storage_paths: [] }) as {
      expired_sessions?: number;
      storage_paths?: string[];
    };
    const paths = Array.isArray(res.storage_paths) ? res.storage_paths.filter(Boolean) : [];
    let purgedObjects = 0;
    for (let i = 0; i < paths.length; i += 100) {
      const batch = paths.slice(i, i + 100);
      const { data: removed } = await admin.storage.from('upload_staging').remove(batch);
      purgedObjects += removed?.length ?? 0;
    }
    return jsonResponse({ expired_sessions: res.expired_sessions ?? 0, purged_objects: purgedObjects }, 200);
  }

  // Authenticate caller via Supabase JWT
  const authHeader = req.headers.get('authorization') ?? '';
  const jwt = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!jwt) {
    return jsonResponse({ error: 'Authentication required' }, 401);
  }
  const { data: userRes, error: authErr } = await admin.auth.getUser(jwt);
  if (authErr || !userRes?.user) {
    return jsonResponse({ error: 'Invalid or expired session' }, 401);
  }
  const userId = userRes.user.id;

  const sessionId = body.session_id;
  if (!sessionId) {
    return jsonResponse({ error: 'session_id is required' }, 400);
  }

  // Verify the session belongs strictly to the authenticated caller
  const { data: session, error: sessErr } = await admin
    .from('file_upload_sessions')
    .select('*')
    .eq('id', sessionId)
    .eq('created_by', userId)
    .maybeSingle();

  if (sessErr || !session) {
    return jsonResponse({ error: 'Upload session not found or access denied' }, 404);
  }

  // Mode 2: Promote explicitly accepted staged file(s) to permanent tree Storage
  if (body.action === 'promote') {
    const promotions = Array.isArray(body.promotions) ? body.promotions : [];
    if (promotions.length === 0) {
      return jsonResponse({ promoted: {} }, 200);
    }

    const { data: files, error: fErr } = await admin
      .from('staged_upload_files')
      .select('*')
      .eq('session_id', sessionId)
      .eq('created_by', userId);
    if (fErr) return jsonResponse({ error: fErr.message }, 500);

    const fileMap = new Map<string, StagedFileRow>((files ?? []).map((f) => [f.id, f as StagedFileRow]));
    const promoted: Record<string, string> = {};

    for (const item of promotions) {
      const staged = fileMap.get(item.file_id);
      if (!staged) continue;
      if (staged.status === 'committed' && (staged as unknown as { committed_public_url?: string }).committed_public_url) {
        promoted[staged.id] = (staged as unknown as { committed_public_url: string }).committed_public_url;
        continue;
      }

      const { data: blob, error: dlErr } = await admin.storage
        .from('upload_staging')
        .download(staged.storage_path);
      if (dlErr || !blob) {
        return jsonResponse({ error: `Failed reading staged file ${staged.file_name}` }, 500);
      }

      const safePerson = (item.target_person_id || 'shared').replace(/[^\w-]/g, '_') || 'shared';
      const ext = (staged.file_name.match(/\.([a-z0-9]{1,5})$/i)?.[1] ?? 'bin').toLowerCase();
      const targetPath =
        item.kind === 'photo'
          ? `trees/${session.tree_id}/${safePerson}/${crypto.randomUUID()}.jpg`
          : `trees/${session.tree_id}/docs/${safePerson}/${crypto.randomUUID()}.${ext}`;

      const { error: upErr } = await admin.storage
        .from('photos')
        .upload(targetPath, blob, {
          contentType: staged.mime_type || 'application/octet-stream',
          cacheControl: '31536000',
          upsert: false,
        });
      if (upErr) {
        return jsonResponse({ error: `Failed committing file: ${upErr.message}` }, 500);
      }

      const publicUrl = admin.storage.from('photos').getPublicUrl(targetPath).data.publicUrl;
      promoted[staged.id] = publicUrl;

      await admin
        .from('staged_upload_files')
        .update({
          status: 'committed',
          committed_public_url: publicUrl,
          updated_at: new Date().toISOString(),
        })
        .eq('id', staged.id);

      // Remove temporary staging copy once promoted
      await admin.storage.from('upload_staging').remove([staged.storage_path]).catch(() => undefined);
    }

    return jsonResponse({ promoted }, 200);
  }

  // Mode 3: Analyze staged file(s) with caller's Vault-encrypted BYOK AI key
  try {
    await admin
      .from('file_upload_sessions')
      .update({ status: 'analyzing', error_message: null, updated_at: new Date().toISOString() })
      .eq('id', sessionId);

    // Decrypt ONLY the caller's own Vault key
    const { data: keyMeta } = await admin
      .from('user_api_keys')
      .select('vault_secret_id, key_hint')
      .eq('user_id', userId)
      .eq('provider', session.provider)
      .eq('is_active', true)
      .maybeSingle();

    if (!keyMeta?.vault_secret_id) {
      throw new Error(`No connected ${session.provider} API key found in Settings -> AI keys`);
    }

    const { data: secretRow } = await admin
      .schema('vault')
      .from('decrypted_secrets')
      .select('decrypted_secret')
      .eq('id', keyMeta.vault_secret_id)
      .single();

    const apiKey = secretRow?.decrypted_secret as string | undefined;
    if (!apiKey) {
      throw new Error('Personal AI key could not be decrypted from Vault');
    }

    // Load staged files for this session
    let filesQuery = admin
      .from('staged_upload_files')
      .select('*')
      .eq('session_id', sessionId)
      .eq('created_by', userId)
      .in('status', ['staged', 'failed'])
      .order('created_at', { ascending: true });

    if (Array.isArray(body.file_ids) && body.file_ids.length > 0) {
      filesQuery = filesQuery.in('id', body.file_ids);
    }

    const { data: stagedRows, error: filesErr } = await filesQuery;
    if (filesErr) throw new Error(filesErr.message);

    const stagedFiles = (stagedRows ?? []) as StagedFileRow[];
    if (stagedFiles.length === 0) {
      await admin
        .from('file_upload_sessions')
        .update({ status: 'ready', updated_at: new Date().toISOString() })
        .eq('id', sessionId);
      return jsonResponse({ session_id: sessionId, analyzed: 0, proposals: 0 }, 200);
    }

    // Build privacy-filtered tree context summary
    const [{ data: peopleRows }, { data: unionRows }] = await Promise.all([
      admin.from('people').select('id, data').eq('tree_id', session.tree_id).limit(400),
      admin.from('unions').select('id, data').eq('tree_id', session.tree_id).limit(400),
    ]);

    const peopleList = (peopleRows ?? []) as PersonRow[];
    const livingCount = peopleList.filter((r) => !r.data?.deceased).length;
    const treeSummary = buildPrivacyFilteredTreeContext(
      peopleList,
      (unionRows ?? []) as UnionRow[],
      session.focus_person_id,
    );

    const uiLang = typeof body.ui_lang === 'string' ? body.ui_lang.slice(0, 8) : 'en';
    let totalProposals = 0;
    const providerId = session.provider as 'anthropic' | 'openai' | 'gemini';

    for (const file of stagedFiles) {
      let callLogId: string | null = null;
      try {
        await admin
          .from('staged_upload_files')
          .update({ status: 'analyzing', progress_pct: 25, error_message: null, updated_at: new Date().toISOString() })
          .eq('id', file.id);

        if (file.size_bytes > MAX_INLINE_FILE_BYTES) {
          throw new Error('File exceeds maximum inline AI analysis size (12 MB)');
        }

        const { data: blob, error: dlErr } = await admin.storage
          .from('upload_staging')
          .download(file.storage_path);
        if (dlErr || !blob) {
          throw new Error(`Could not read staged file: ${dlErr?.message ?? 'missing'}`);
        }

        const bytes = new Uint8Array(await blob.arrayBuffer());
        const prompt = buildAnalysisPrompt({
          fileName: file.file_name,
          mimeType: file.mime_type,
          contextNote: session.context_note ?? '',
          uiLang,
          treeSummary,
        });

        await admin
          .from('staged_upload_files')
          .update({ progress_pct: 60, updated_at: new Date().toISOString() })
          .eq('id', file.id);

        const toolCap = file.mime_type.startsWith('image/')
          ? 'vision'
          : file.mime_type === 'application/pdf'
            ? 'pdf_document'
            : 'text_analysis';

        // Record prompt-free live AI call entry BEFORE invoking external provider
        callLogId = await createAiCallLog(admin, {
          userId,
          treeId: session.tree_id,
          feature: 'file_upload',
          parentJobId: sessionId,
          targetPersonId: session.focus_person_id,
          targetLabel: file.file_name,
          provider: providerId,
          model: modelForProvider(providerId),
          keyHint: (keyMeta as { key_hint?: string | null }).key_hint ?? null,
          toolsUsed: [toolCap],
          status: 'in_progress',
          stageLabel: `Analyzing ${file.file_name} with ${providerDisplayName(providerId)}…`,
          attemptNumber: 1,
          maxAttempts: 1,
          inputSummary: {
            targetType: 'uploaded_file',
            fileName: file.file_name,
            mimeType: file.mime_type,
            fileSizeBytes: file.size_bytes,
            treeContextPeopleCount: Math.min(peopleList.length, 220),
            livingPeopleCount: livingCount,
            livingPeopleDetailsRedacted: true,
            userContextNoteIncluded: Boolean(session.context_note?.trim()),
          },
        });

        const result = await analyzeWithProvider({
          provider: providerId,
          apiKey,
          prompt,
          mimeType: file.mime_type,
          fileName: file.file_name,
          bytes,
        });

        // Persist extracted clues and private draft proposals (NEVER touches `people` or `unions`)
        await admin
          .from('staged_upload_files')
          .update({
            status: 'ready',
            progress_pct: 100,
            extracted_clues: result.extractedClues,
            updated_at: new Date().toISOString(),
          })
          .eq('id', file.id);

        let fileProposalsCount = 0;
        if (result.proposals.length > 0) {
          const validIds = new Set(peopleList.map((r) => r.id));
          const rowsToInsert = result.proposals.map((p) => ({
            session_id: sessionId,
            file_id: file.id,
            tree_id: session.tree_id,
            created_by: userId,
            proposal_kind: normalizeProposalKind(p.proposalKind),
            target_person_ids: (Array.isArray(p.targetPersonIds) ? p.targetPersonIds : []).filter(
              (id) => typeof id === 'string' && validIds.has(id),
            ),
            confidence_score: Math.max(5, Math.min(99, Math.round(Number(p.confidenceScore) || 60))),
            title: String(p.title || 'Attach file as Document').slice(0, 200),
            reasoning: String(p.reasoning || '').slice(0, 800),
            payload: p.payload && typeof p.payload === 'object' ? p.payload : {},
            decision: 'pending',
          }));

          const { error: insErr } = await admin.from('file_upload_proposals').insert(rowsToInsert);
          if (insErr) throw new Error(insErr.message);
          fileProposalsCount = rowsToInsert.length;
          totalProposals += fileProposalsCount;
        }

        const inTok = result.inputTokens ?? 0;
        const outTok = result.outputTokens ?? 0;
        const estCost = estimateAiCallCostUsd(providerId, inTok, outTok);
        await updateAiCallLog(admin, callLogId, {
          status: 'succeeded',
          stageLabel: 'Completed',
          httpStatus: 200,
          inputTokens: inTok,
          outputTokens: outTok,
          estimatedSpendUsd: estCost,
          proposalsCount: fileProposalsCount,
          outcomeSummary:
            fileProposalsCount > 0
              ? `Analyzed ${file.file_name} and generated ${fileProposalsCount} proposal(s). Tree unchanged until confirmed.`
              : `Analyzed ${file.file_name} with no matching proposals.`,
          completed: true,
        });
      } catch (fileErr) {
        const msg = fileErr instanceof Error ? fileErr.message : String(fileErr);
        const safeErr = sanitizeAiCallError(fileErr);
        await updateAiCallLog(admin, callLogId, {
          status: safeErr.status,
          stageLabel: safeErr.status === 'timed_out' ? 'Timed out' : 'Failed',
          httpStatus: safeErr.httpStatus,
          errorCode: safeErr.errorCode,
          errorMessage: safeErr.errorMessage,
          outcomeSummary: safeErr.errorMessage,
          completed: true,
        });
        await admin
          .from('staged_upload_files')
          .update({
            status: 'failed',
            progress_pct: 100,
            error_message: msg.slice(0, 500),
            updated_at: new Date().toISOString(),
          })
          .eq('id', file.id);
      }
    }

    await admin
      .from('file_upload_sessions')
      .update({ status: 'ready', updated_at: new Date().toISOString() })
      .eq('id', sessionId);

    return jsonResponse({ session_id: sessionId, analyzed: stagedFiles.length, proposals: totalProposals }, 200);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await admin
      .from('file_upload_sessions')
      .update({ status: 'failed', error_message: msg.slice(0, 500), updated_at: new Date().toISOString() })
      .eq('id', sessionId);
    return jsonResponse({ error: msg }, 500);
  }
});

/**
 * Privacy-filtered tree context summary:
 * - Living individuals: names, sex, and relationship links ONLY (zero birth dates, bios, facts, docs, or photos).
 * - Deceased individuals: names (Latin + native), sex, birth/death/burial dates & places, hasPhoto flag, and links.
 */
function buildPrivacyFilteredTreeContext(
  people: PersonRow[],
  unions: UnionRow[],
  focusPersonId?: string | null,
): string {
  const focusNeighbors = new Set<string>();
  if (focusPersonId) {
    focusNeighbors.add(focusPersonId);
    for (const u of unions) {
      const members = [...(u.data.partners ?? []), ...(u.data.children ?? [])];
      if (members.includes(focusPersonId)) {
        for (const m of members) focusNeighbors.add(m);
      }
    }
  }

  const ordered = [...people].sort((a, b) => {
    const aFocus = focusNeighbors.has(a.id) ? 0 : 1;
    const bFocus = focusNeighbors.has(b.id) ? 0 : 1;
    if (aFocus !== bFocus) return aFocus - bFocus;
    return a.id.localeCompare(b.id);
  });

  const personLines = ordered.slice(0, 220).map((row) => {
    const d = row.data ?? {};
    const latin = [d.firstName, d.lastName].filter(Boolean).join(' ').trim();
    const native = [d.firstNameHe, d.lastNameHe].filter(Boolean).join(' ').trim();
    const married = d.marriedName || d.marriedNameHe || '';
    const isDeceased = Boolean(d.deceased);

    // STRICT LIVING PRIVACY GUARDRAIL: living people expose names + sex + status ONLY.
    if (!isDeceased) {
      return JSON.stringify({
        id: row.id,
        name: latin || native || row.id,
        nativeName: native || undefined,
        marriedName: married || undefined,
        sex: d.sex ?? 'U',
        living: true,
      });
    }

    return JSON.stringify({
      id: row.id,
      name: latin || native || row.id,
      nativeName: native || undefined,
      marriedName: married || undefined,
      sex: d.sex ?? 'U',
      living: false,
      birth: d.birth ? { date: d.birth.date, place: d.birth.place } : undefined,
      death: d.death ? { date: d.death.date, place: d.death.place } : undefined,
      burial: d.burial ? { date: d.burial.date, place: d.burial.place } : undefined,
      hasPhoto: Boolean(d.photo),
    });
  });

  const unionLines = unions.slice(0, 220).map((u) =>
    JSON.stringify({
      id: u.id,
      partners: u.data.partners ?? [],
      children: u.data.children ?? [],
      marriage: u.data.marriage ? { date: u.data.marriage.date, place: u.data.marriage.place } : undefined,
    }),
  );

  return `PEOPLE:\n${personLines.join('\n')}\n\nUNIONS:\n${unionLines.join('\n')}`;
}

function buildAnalysisPrompt(args: {
  fileName: string;
  mimeType: string;
  contextNote: string;
  uiLang: string;
  treeSummary: string;
}): string {
  return [
    'You are a genealogical archive assistant for My Family Tree.',
    'Analyze the attached family file (photograph, civil certificate, headstone, letter, or text note) and produce structured, transparent PROPOSALS ONLY.',
    'Rules:',
    '1. Never invent facts not visible in the file or user note. Cite exact clues in `reasoning`.',
    '2. Respect living-people privacy: never propose publishing sensitive private IDs, addresses, or phone numbers of living individuals.',
    '3. Match extracted clues to existing person IDs from PEOPLE below when supported by names, dates, places, or relatives. Use exact IDs from PEOPLE.',
    '4. Always include at least one file-attachment proposal (`attach_document`, `set_portrait`, or `attach_multi` when multiple relatives appear, e.g. marriage certificate or group photo).',
    '5. When clear life-event dates/places (`birth.date`, `birth.place`, `death.date`, `death.place`, `burial.date`, `burial.place`, `bio`, `fact`) or a clearly named unrecorded relative (`new_person` with `relation` in parent|partner|child|sibling) appear, add separate individually-toggleable proposals.',
    `6. Write titles, summaries, and reasoning in language code "${args.uiLang}" (fallback English).`,
    '7. Return ONLY valid JSON matching this exact schema (no markdown fences):',
    '{',
    '  "extractedClues": {',
    '    "documentType": "portrait | marriage_certificate | birth_certificate | death_certificate | gravestone | letter | other",',
    '    "summary": "short 1-2 sentence summary",',
    '    "ocrExcerpt": "short verbatim transcription or key visual details",',
    '    "names": ["..."],',
    '    "dates": ["YYYY-MM-DD or YYYY"],',
    '    "places": ["..."],',
    '    "relationships": ["..."]',
    '  },',
    '  "proposals": [',
    '    {',
    '      "proposalKind": "attach_document | set_portrait | attach_multi | field_update | new_person",',
    '      "targetPersonIds": ["existing_person_id"],',
    '      "confidenceScore": 85,',
    '      "title": "Concise action title",',
    '      "reasoning": "Plain-language explanation of why this match is proposed",',
    '      "payload": {',
    '        "additionMode": "document | portrait | portrait_and_doc | multi_doc",',
    '        "docTitle": "Suggested human-readable document title",',
    '        "field": "birth.date | birth.place | death.date | death.place | burial.date | burial.place | bio | fact",',
    '        "currentValue": "current value if known",',
    '        "proposedValue": "proposed string or {label, value} for fact",',
    '        "relation": "parent | partner | child | sibling",',
    '        "anchorPersonId": "existing_person_id",',
    '        "newPerson": { "firstName": "", "lastName": "", "sex": "M|F|U", "deceased": true }',
    '      }',
    '    }',
    '  ]',
    '}',
    '',
    `FILE NAME: ${args.fileName} (${args.mimeType})`,
    args.contextNote ? `USER CONTEXT NOTE: ${args.contextNote}` : '',
    '',
    args.treeSummary,
  ]
    .filter(Boolean)
    .join('\n');
}

function normalizeProposalKind(k: unknown): RawAiProposal['proposalKind'] {
  if (
    k === 'attach_document' ||
    k === 'set_portrait' ||
    k === 'attach_multi' ||
    k === 'field_update' ||
    k === 'new_person'
  ) {
    return k;
  }
  return 'attach_document';
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function parseAiResult(text: string): AiAnalysisResult {
  const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim();
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (!match) {
    return {
      extractedClues: {
        documentType: 'other',
        summary: 'Unable to parse structured clues from AI response.',
        ocrExcerpt: cleaned.slice(0, 400),
        names: [],
        dates: [],
        places: [],
        relationships: [],
      },
      proposals: [],
    };
  }
  const parsed = JSON.parse(match[0]) as Partial<AiAnalysisResult>;
  const c = parsed.extractedClues ?? ({} as Partial<ExtractedClues>);
  return {
    extractedClues: {
      documentType: String(c.documentType || 'other'),
      summary: String(c.summary || ''),
      ocrExcerpt: String(c.ocrExcerpt || ''),
      names: Array.isArray(c.names) ? c.names.map(String) : [],
      dates: Array.isArray(c.dates) ? c.dates.map(String) : [],
      places: Array.isArray(c.places) ? c.places.map(String) : [],
      relationships: Array.isArray(c.relationships) ? c.relationships.map(String) : [],
    },
    proposals: Array.isArray(parsed.proposals) ? parsed.proposals : [],
  };
}

async function analyzeWithProvider(args: {
  provider: 'anthropic' | 'openai' | 'gemini';
  apiKey: string;
  prompt: string;
  mimeType: string;
  fileName: string;
  bytes: Uint8Array;
}): Promise<AiAnalysisResult> {
  const isText = args.mimeType === 'text/plain' || args.fileName.toLowerCase().endsWith('.txt');
  const isPdf = args.mimeType === 'application/pdf' || args.fileName.toLowerCase().endsWith('.pdf');
  const isImage = args.mimeType.startsWith('image/');

  const textBody = isText ? new TextDecoder('utf-8', { fatal: false }).decode(args.bytes).slice(0, 30_000) : '';
  const b64 = isText ? '' : bytesToBase64(args.bytes);

  if (args.provider === 'anthropic') {
    const content: unknown[] = [];
    if (isImage) {
      content.push({
        type: 'image',
        source: { type: 'base64', media_type: args.mimeType, data: b64 },
      });
    } else if (isPdf) {
      content.push({
        type: 'document',
        source: { type: 'base64', media_type: 'application/pdf', data: b64 },
      });
    }
    content.push({
      type: 'text',
      text: isText ? `${args.prompt}\n\nTEXT FILE CONTENTS:\n${textBody}` : args.prompt,
    });

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      headers: {
        'content-type': 'application/json',
        'x-api-key': args.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-20250514',
        max_tokens: 2048,
        messages: [{ role: 'user', content }],
      }),
    });
    if (!res.ok) throw new Error(`Anthropic API returned ${res.status}`);
    const body = (await res.json()) as {
      content?: { text?: string }[];
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const parsed = parseAiResult((body.content ?? []).map((c) => c.text ?? '').join('\n'));
    return {
      ...parsed,
      inputTokens: body.usage?.input_tokens ?? 0,
      outputTokens: body.usage?.output_tokens ?? 0,
    };
  }

  if (args.provider === 'openai') {
    const content: unknown[] = [];
    if (isImage) {
      content.push({ type: 'input_image', image_url: `data:${args.mimeType};base64,${b64}` });
    } else if (isPdf) {
      content.push({
        type: 'input_file',
        filename: args.fileName,
        file_data: `data:application/pdf;base64,${b64}`,
      });
    }
    content.push({
      type: 'input_text',
      text: isText ? `${args.prompt}\n\nTEXT FILE CONTENTS:\n${textBody}` : args.prompt,
    });

    const res = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${args.apiKey}`,
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        input: [{ role: 'user', content }],
      }),
    });
    if (!res.ok) throw new Error(`OpenAI API returned ${res.status}`);
    const body = (await res.json()) as {
      output_text?: string;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const parsed = parseAiResult(body.output_text ?? '');
    return {
      ...parsed,
      inputTokens: body.usage?.input_tokens ?? 0,
      outputTokens: body.usage?.output_tokens ?? 0,
    };
  }

  // Google Gemini
  const parts: unknown[] = [];
  if (isImage || isPdf) {
    parts.push({ inline_data: { mime_type: isPdf ? 'application/pdf' : args.mimeType, data: b64 } });
  }
  parts.push({ text: isText ? `${args.prompt}\n\nTEXT FILE CONTENTS:\n${textBody}` : args.prompt });

  const url = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent';
  const res = await fetch(url, {
    method: 'POST',
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    headers: {
      'content-type': 'application/json',
      'x-goog-api-key': args.apiKey,
    },
    body: JSON.stringify({ contents: [{ role: 'user', parts }] }),
  });
  if (!res.ok) throw new Error(`Gemini API returned ${res.status}`);
  const body = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  };
  const text = (body.candidates ?? [])
    .flatMap((c) => c.content?.parts ?? [])
    .map((p) => p.text ?? '')
    .join('\n');
  const parsed = parseAiResult(text);
  return {
    ...parsed,
    inputTokens: body.usageMetadata?.promptTokenCount ?? 0,
    outputTokens: body.usageMetadata?.candidatesTokenCount ?? 0,
  };
}
