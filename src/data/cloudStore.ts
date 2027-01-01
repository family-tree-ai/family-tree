import type { DecisionRecord, FamilyData, Finding, Person, Union } from '../types';
import type { PublicMemorialData, TreeMemorialRecord } from '../lib/memorial';
import {
  DEFAULT_TREE_ID,
  storageObjectPath,
  storageStagingPath,
  supabase,
  type AiPromptTemplate,
  type AuditLogEntry,
  type FileUploadProposalRow,
  type FileUploadSessionRow,
  type InvitePreview,
  type InviteRole,
  type PendingUser,
  type PrivacyAccessLog,
  type Profile,
  type ResearchJobEntry,
  type ResearchProposalEntry,
  type Role,
  type StagedUploadFileRow,
  type SystemAdminOverview,
  type TreeConnectionEntry,
  type TreeInvite,
  type TreeMemberDetail,
  type TreeMembership,
  type TreeRole,
  type TreeStorageQuotaInfo,
  type TreeVisibility,
  type UserApiKey,
  type WorkerAlertEntry,
  type LinkedTreeBranchesPayload,
  type AiActiveCallsPayload,
  type AiCallFeature,
  type AiCallLogEntry,
  type AiCallLogListResponse,
} from '../lib/supabase';
import { stripDisallowedPromptFields } from '../lib/aiCallLogs';
import type { AiProvider } from '../lib/aiKeys';
import { generateInviteCode } from '../lib/invites';
import { diffData, type Change } from '../lib/diff';
import { prefs } from '../lib/prefs';
import { DEFAULT_QUOTAS, inferMimeType, type PlatformQuotas } from '../lib/quotas';

export interface Suggestion {
  id: string;
  created_by: string;
  created_at: string;
  summary: string | null;
  change: Change;
  status: 'pending' | 'approved' | 'rejected';
  decided_by?: string | null;
  decided_at: string | null;
}

export interface RegisterForm {
  firstNameHe: string;
  lastNameHe: string;
  firstName: string;
  lastName: string;
  father: string;
  mother: string;
}

export interface RegisterResult {
  status: 'linked' | 'pending';
  person_id?: string;
  attempts_left?: number;
}

const sb = () => {
  if (!supabase) throw new Error('Supabase is not configured');
  return supabase;
};

function must<T>(r: { data: T; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data;
}

const chunks = <T,>(list: T[], size: number) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

/** Read a whole table scoped by tree_id, page by page (Supabase returns at most 1000 rows per request). */
async function selectAll<T>(table: string, columns = '*', treeId?: string): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    let query = sb().from(table).select(columns);
    if (treeId) query = query.eq('tree_id', treeId);
    const rows = must(await query.range(from, from + 999)) as T[];
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

async function dataUrlToBlob(url: string): Promise<Blob> {
  return (await fetch(url)).blob();
}

/** A source copy that still has to go to Storage: "local:<file>" (src/data/sources.local/, dev server) or inline data. */
function pendingCopy(f: Finding): string | undefined {
  const url = f.sourceCopy?.url;
  return url && (url.startsWith('local:') || url.startsWith('data:')) ? url : undefined;
}

/** Read a table with extra columns that older databases may not have yet (added by Supabase migrations); fall back without them. */
async function selectWithOptional<T>(table: string, columns: string, optional: string, treeId?: string): Promise<T[]> {
  try {
    return await selectAll<T>(table, `${columns}, ${optional}`, treeId);
  } catch {
    return selectAll<T>(table, columns, treeId);
  }
}

/** The inline (data:) picture of a photo or document finding, if it has one. */
function inlineUrl(f: Finding): string | undefined {
  if (f.field === 'photo' && typeof f.value === 'string' && f.value.startsWith('data:')) return f.value;
  if (f.field === 'document') {
    const url = (f.value as { url?: string } | null)?.url;
    if (url?.startsWith('data:')) return url;
  }
  return undefined;
}

export class CloudStore {
  /** The data as last loaded or saved, to work out what changed on the next save. */
  private snapshot: FamilyData = { people: {}, unions: {} };
  /** Currently selected family tree (defaults to Tree #1). */
  private activeTreeId: string = prefs.get('treeId') || DEFAULT_TREE_ID;

  getActiveTreeId(): string {
    return this.activeTreeId;
  }

  setActiveTreeId(treeId: string): void {
    const next = treeId || DEFAULT_TREE_ID;
    this.activeTreeId = next;
    prefs.set('treeId', next === DEFAULT_TREE_ID ? null : next);
  }

  async userId(): Promise<string | undefined> {
    return (await sb().auth.getUser()).data.user?.id;
  }

  /** Lists all trees the signed-in user belongs to (falls back gracefully if multi-tree tables are not yet present). */
  async listMyTrees(): Promise<TreeMembership[]> {
    const uid = await this.userId();
    if (!uid) return [];
    try {
      type MemberRow = {
        tree_id: string;
        role: TreeRole;
        person_id: string | null;
        trees:
          | { id: string; name: string; slug: string | null; visibility: TreeVisibility; home_person_id: string | null }
          | { id: string; name: string; slug: string | null; visibility: TreeVisibility; home_person_id: string | null }[]
          | null;
      };
      const rows = must(
        await sb()
          .from('tree_members')
          .select('tree_id, role, person_id, trees(id, name, slug, visibility, home_person_id)')
          .eq('user_id', uid)
          .order('joined_at', { ascending: true }),
      ) as MemberRow[];
      return rows.map((r) => {
        const t = Array.isArray(r.trees) ? r.trees[0] : r.trees;
        return {
          tree_id: r.tree_id,
          name: t?.name ?? 'Family Tree',
          slug: t?.slug ?? null,
          visibility: t?.visibility ?? 'private',
          role: r.role,
          person_id: r.person_id,
          home_person_id: t?.home_person_id ?? null,
        };
      });
    } catch {
      return [];
    }
  }

  // ---------- profile & registration ----------

  async myProfile(): Promise<Profile | null> {
    const uid = await this.userId();
    if (!uid) return null;
    return must(await sb().from('profiles').select('*').eq('user_id', uid).maybeSingle()) as Profile | null;
  }

  async updateMyProfile(patch: {
    displayName?: string | null;
    avatarUrl?: string | null;
    preferredLang?: 'en' | 'he' | 'fr' | 'es' | 'pt' | 'de' | 'ru' | 'ar' | 'ja' | 'zh' | null;
    notificationPrefs?: { research_completed: boolean; connection_match: boolean; backup_reminders: boolean } | null;
  }): Promise<Profile> {
    return must(
      await sb().rpc('update_my_profile', {
        p_display_name: patch.displayName ?? null,
        p_avatar_url: patch.avatarUrl ?? null,
        p_preferred_lang: patch.preferredLang ?? null,
        p_notification_prefs: patch.notificationPrefs ?? null,
      }),
    ) as Profile;
  }

  async register(f: RegisterForm): Promise<RegisterResult> {
    return must(
      await sb().rpc('register_profile', {
        first_he: f.firstNameHe, last_he: f.lastNameHe, first_en: f.firstName, last_en: f.lastName,
        father: f.father, mother: f.mother,
      }),
    ) as RegisterResult;
  }

  // ---------- the tree ----------

  /** Members and admins get everything; a pending account gets names and links only. */
  async load(namesOnly: boolean, treeId: string = this.activeTreeId): Promise<FamilyData> {
    let data: FamilyData;
    if (namesOnly) {
      data = (must(await sb().rpc('tree_names', { p_tree_id: treeId })) as FamilyData | null) ?? { people: {}, unions: {} };
    } else {
      const [people, unions] = await Promise.all([
        selectAll<{ id: string; data: Person }>('people', 'id, data', treeId),
        selectAll<{ id: string; data: Union }>('unions', 'id, data', treeId),
      ]);
      data = {
        people: Object.fromEntries(people.map((r) => [r.id, { ...r.data, id: r.id }])),
        unions: Object.fromEntries(unions.map((r) => [r.id, { ...r.data, id: r.id }])),
      };
    }
    this.snapshot = data;
    return data;
  }

  /**
   * Guests (and accounts waiting for approval): names and links of everyone, details of people who died.
   * `home` is the person the guests' tree is drawn around.
   */
  async loadGuest(treeId: string = this.activeTreeId): Promise<{ data: FamilyData; home?: string }> {
    const r = must(await sb().rpc('guest_tree', { p_tree_id: treeId })) as (FamilyData & { home?: string | null }) | null;
    const data: FamilyData = { people: r?.people ?? {}, unions: r?.unions ?? {} };
    this.snapshot = data;
    return { data, home: r?.home ?? undefined };
  }

  /** Admins only: write what changed since the last load/save. */
  async save(next: FamilyData): Promise<void> {
    const change = diffData(this.snapshot, next);
    const uid = await this.userId();
    const now = new Date().toISOString();
    const treeId = this.activeTreeId;
    for (const table of ['people', 'unions'] as const) {
      const entries = Object.entries(change[table]);
      const upserts = entries
        .filter(([, v]) => v.after)
        .map(([id, v]) => ({ id, tree_id: treeId, data: v.after, updated_at: now, updated_by: uid }));
      const deletes = entries.filter(([, v]) => !v.after).map(([id]) => id);
      // insert people before the unions that point at them; delete unions before people
      for (const part of chunks(upserts, 200)) must(await sb().from(table).upsert(part));
      for (const part of chunks(deletes, 200)) must(await sb().from(table).delete().eq('tree_id', treeId).in('id', part));
    }
    this.snapshot = next;
  }

  async checkTreeUploadQuota(fileBytes: number, mimeType: string, treeId: string = this.activeTreeId): Promise<void> {
    must(
      await sb().rpc('check_tree_upload_quota', {
        p_tree_id: treeId,
        p_file_bytes: fileBytes,
        p_mime_type: mimeType,
      }),
    );
  }

  async getPlatformQuotas(): Promise<PlatformQuotas> {
    try {
      const { data } = await sb().from('platform_quotas').select('*').eq('id', 1).maybeSingle();
      return (data as PlatformQuotas | null) ?? DEFAULT_QUOTAS;
    } catch {
      return DEFAULT_QUOTAS;
    }
  }

  async uploadPhoto(personId: string, blob: Blob): Promise<string> {
    const mime = blob.type || 'image/jpeg';
    await this.checkTreeUploadQuota(blob.size, mime);
    const path = storageObjectPath(this.activeTreeId, 'photo', personId, 'photo.jpg');
    must(
      await sb()
        .storage.from('photos')
        .upload(path, blob, { contentType: mime, cacheControl: '31536000', upsert: false }),
    );
    return sb().storage.from('photos').getPublicUrl(path).data.publicUrl;
  }

  /** Stores a document or picture for a person; the file name stays random so the address can't be guessed. */
  async uploadFile(personId: string, blob: Blob, fileName: string): Promise<string> {
    const mime = inferMimeType(fileName, blob.type || '') || 'application/octet-stream';
    await this.checkTreeUploadQuota(blob.size, mime);
    const path = storageObjectPath(this.activeTreeId, 'doc', personId, fileName);
    must(
      await sb()
        .storage.from('photos')
        .upload(path, blob, { contentType: mime, cacheControl: '31536000', upsert: false }),
    );
    return sb().storage.from('photos').getPublicUrl(path).data.publicUrl;
  }

  /** Research files keep pictures inline (data: URLs); move them to Storage before the findings go to the cloud. */
  private async storeInlineFiles(findings: Finding[], onProgress?: (msg: string) => void): Promise<Finding[]> {
    const inline = findings.filter((f) => inlineUrl(f) !== undefined || pendingCopy(f) !== undefined);
    let done = 0;
    const out: Finding[] = [];
    const stored = new Map<string, string>(); // the same scan attached to several people is uploaded once
    for (let f of findings) {
      // the saved source page (PDF): one file per page, shared by every finding from it
      const copy = pendingCopy(f);
      if (copy) {
        onProgress?.(`📄 ${++done}/${inline.length}`);
        let target = stored.get(copy);
        if (!target) {
          const res = await fetch(copy.startsWith('local:') ? `/src/data/sources.local/${copy.slice(6)}` : copy);
          if (!res.ok) throw new Error(`source copy missing: ${copy}`);
          target = await this.uploadFile('sources', await res.blob(), f.sourceCopy!.name ?? 'source.pdf');
          stored.set(copy, target);
        }
        f = { ...f, sourceCopy: { ...f.sourceCopy!, url: target } };
      }
      const url = inlineUrl(f);
      if (url === undefined) {
        out.push(f);
        continue;
      }
      if (!copy) onProgress?.(`📄 ${++done}/${inline.length}`);
      const blob = await dataUrlToBlob(url);
      if (f.field === 'photo') {
        const target = stored.get(url) ?? (await this.uploadPhoto(f.personId.replace(/[^\w-]/g, '_'), blob));
        stored.set(url, target);
        out.push({ ...f, value: target });
      } else {
        const v = f.value as { url: string; name?: string };
        const name = v.name ?? `document.${blob.type === 'application/pdf' ? 'pdf' : 'jpg'}`;
        const target = stored.get(url) ?? (await this.uploadFile(f.personId, blob, name));
        stored.set(url, target);
        out.push({ ...f, value: { ...v, name, url: target } });
      }
    }
    return out;
  }

  // ---------- suggestions ----------

  async suggest(change: Change, summary: string): Promise<void> {
    must(await sb().from('suggestions').insert({ tree_id: this.activeTreeId, change, summary }));
  }

  async listSuggestions(): Promise<Suggestion[]> {
    return must(
      await sb()
        .from('suggestions')
        .select('*')
        .eq('tree_id', this.activeTreeId)
        .order('created_at', { ascending: false })
        .limit(500),
    ) as Suggestion[];
  }

  /** Returns who decided and when, as stored. */
  async setSuggestionStatus(id: string, status: Suggestion['status']): Promise<{ decided_by: string | null; decided_at: string }> {
    const uid = (await this.userId()) ?? null;
    const at = new Date().toISOString();
    must(await sb().from('suggestions').update({ status, decided_by: uid, decided_at: at }).eq('id', id).eq('tree_id', this.activeTreeId));
    return { decided_by: uid, decided_at: at };
  }

  // ---------- research ----------

  async loadFindings(): Promise<Finding[]> {
    const rows = await selectWithOptional<{ id: string; data: Finding & { _pos?: number }; added_by?: string | null; added_at?: string | null }>(
      'findings', 'id, data', 'added_by, added_at', this.activeTreeId);
    return rows
      .map((r) => ({ ...r.data, addedBy: r.added_by ?? undefined, addedAt: r.added_at ?? undefined }))
      .sort((a, b) => (a._pos ?? 0) - (b._pos ?? 0));
  }

  /** Each decision with who made it and when (older records keep those only in the table's columns). */
  async loadDecisions(): Promise<Record<string, DecisionRecord>> {
    const rows = await selectWithOptional<{ finding_id: string; record: DecisionRecord; decided_by?: string | null; decided_at?: string | null }>(
      'finding_decisions', 'finding_id, record', 'decided_by, decided_at', this.activeTreeId);
    return Object.fromEntries(rows.map((r) => [r.finding_id, {
      ...r.record, by: r.record.by ?? r.decided_by ?? undefined, at: r.record.at ?? r.decided_at ?? undefined,
    }]));
  }

  async saveDecision(findingId: string, record: DecisionRecord | null): Promise<void> {
    if (record) {
      const row = {
        finding_id: findingId,
        tree_id: this.activeTreeId,
        record,
        decided_at: record.at ?? new Date().toISOString(),
        decided_by: record.by ?? (await this.userId()),
      };
      must(await sb().from('finding_decisions').upsert(row));
    } else must(await sb().from('finding_decisions').delete().eq('finding_id', findingId).eq('tree_id', this.activeTreeId));
  }

  /** Replaces findings already in the cloud with improved versions (same place in the list). Files still on this computer are stored first. */
  async updateFindings(findings: Finding[], onProgress?: (msg: string) => void): Promise<void> {
    const ready = await this.storeInlineFiles(findings, onProgress);
    const treeId = this.activeTreeId;
    const rows = ready.map((f) => {
      const { addedBy: _b, addedAt: _a, ...data } = f;
      return { id: f.id, tree_id: treeId, data };
    });
    for (const part of chunks(rows, 200)) must(await sb().from('findings').upsert(part));
  }

  /** A rejected finding's saved source page: delete the file and keep the finding without it. */
  async dropSourceCopy(f: Finding): Promise<Finding> {
    const url = f.sourceCopy?.url ?? '';
    const marker = '/storage/v1/object/public/photos/';
    const at = url.indexOf(marker);
    if (at >= 0) {
      const removed = must(await sb().storage.from('photos').remove([decodeURIComponent(url.slice(at + marker.length).split('?')[0])]));
      if (!removed?.length) throw new Error('file not deleted (storage policy missing?)');
    }
    const { data } = must(await sb().from('findings').select('data').eq('id', f.id).single()) as unknown as { data: Finding };
    const next = { ...data, sourceCopy: data.sourceCopy ? { ...data.sourceCopy, url: '' } : undefined } as Finding;
    must(await sb().from('findings').update({ data: next }).eq('id', f.id));
    return { ...next, addedBy: f.addedBy, addedAt: f.addedAt };
  }

  // ---------- users ----------

  async listProfiles(): Promise<Profile[]> {
    return must(await sb().from('profiles').select('*').order('created_at', { ascending: false })) as Profile[];
  }

  async setRole(userId: string, role: Role): Promise<void> {
    must(await sb().from('profiles').update({ role }).eq('user_id', userId));
  }

  async link(userId: string, personId: string | null): Promise<void> {
    must(await sb().rpc('admin_link', { target: userId, pid: personId }));
  }

  async listPendingUsers(): Promise<PendingUser[]> {
    try {
      return must(
        await sb()
          .from('pending_users')
          .select('*')
          .eq('tree_id', this.activeTreeId)
          .order('created_at', { ascending: false }),
      ) as PendingUser[];
    } catch {
      // Older databases may not have applied the latest migrations yet.
      return [];
    }
  }

  async inviteUser(email: string, role: InviteRole, personId: string | null): Promise<PendingUser> {
    const normalized = email.trim().toLowerCase();
    return must(
      await sb()
        .from('pending_users')
        .insert({ email: normalized, tree_id: this.activeTreeId, role, person_id: personId })
        .select('*')
        .single(),
    ) as PendingUser;
  }

  async deletePendingUser(email: string): Promise<void> {
    must(await sb().from('pending_users').delete().eq('email', email).eq('tree_id', this.activeTreeId));
  }

  // ---------- multi-tree members & shareable invite links (Issue #24) ----------

  async listTreeMembers(treeId: string = this.activeTreeId): Promise<TreeMemberDetail[]> {
    try {
      const rows = must(await sb().rpc('list_tree_members', { p_tree_id: treeId })) as TreeMemberDetail[] | null;
      return rows ?? [];
    } catch {
      return [];
    }
  }

  async updateTreeMemberRole(userId: string, role: TreeRole, treeId: string = this.activeTreeId): Promise<void> {
    must(
      await sb()
        .from('tree_members')
        .update({ role })
        .eq('tree_id', treeId)
        .eq('user_id', userId),
    );
  }

  async removeTreeMember(userId: string, treeId: string = this.activeTreeId): Promise<void> {
    must(
      await sb()
        .from('tree_members')
        .delete()
        .eq('tree_id', treeId)
        .eq('user_id', userId),
    );
  }

  async listTreeInvites(treeId: string = this.activeTreeId): Promise<TreeInvite[]> {
    try {
      return must(
        await sb()
          .from('tree_invites')
          .select('*')
          .eq('tree_id', treeId)
          .is('revoked_at', null)
          .order('created_at', { ascending: false }),
      ) as TreeInvite[];
    } catch {
      return [];
    }
  }

  async createTreeInvite(role: TreeRole = 'viewer', treeId: string = this.activeTreeId): Promise<TreeInvite> {
    const code = generateInviteCode(12);
    return must(
      await sb()
        .from('tree_invites')
        .insert({ tree_id: treeId, code, role })
        .select('*')
        .single(),
    ) as TreeInvite;
  }

  async revokeTreeInvite(inviteId: string, treeId: string = this.activeTreeId): Promise<void> {
    must(
      await sb()
        .from('tree_invites')
        .update({ revoked_at: new Date().toISOString() })
        .eq('id', inviteId)
        .eq('tree_id', treeId),
    );
  }

  async getInvitePreview(code: string): Promise<InvitePreview> {
    return must(await sb().rpc('get_invite_preview', { p_code: code })) as InvitePreview;
  }

  async acceptTreeInvite(code: string): Promise<{ tree_id: string; tree_name: string; role: TreeRole }> {
    return must(await sb().rpc('accept_tree_invite', { p_code: code })) as {
      tree_id: string;
      tree_name: string;
      role: TreeRole;
    };
  }

  async createMyTree(input: {
    name: string;
    people: Person[];
    unions: Union[];
    homePersonId?: string | null;
    visibility?: TreeVisibility;
  }): Promise<{ tree_id: string; name: string; visibility: TreeVisibility; people_count: number; unions_count: number }> {
    return must(
      await sb().rpc('create_my_tree', {
        p_name: input.name,
        p_people: input.people,
        p_unions: input.unions,
        p_home_person_id: input.homePersonId ?? null,
        p_visibility: input.visibility ?? 'public',
      }),
    ) as { tree_id: string; name: string; visibility: TreeVisibility; people_count: number; unions_count: number };
  }

  // ---------- personal AI research keys (Supabase Vault, Issue #25) ----------

  async listUserApiKeys(): Promise<UserApiKey[]> {
    const uid = await this.userId();
    if (!uid) return [];
    try {
      return must(
        await sb()
          .from('user_api_keys')
          .select('id, provider, key_hint, is_active, use_by_default, run_count, estimated_spend_usd, last_validated_at, created_at, updated_at')
          .eq('user_id', uid)
          .order('created_at', { ascending: true }),
      ) as UserApiKey[];
    } catch {
      return [];
    }
  }

  async saveUserApiKey(provider: AiProvider, apiKey: string, useByDefault = true): Promise<UserApiKey> {
    return must(
      await sb().rpc('upsert_user_api_key', {
        p_provider: provider,
        p_api_key: apiKey.trim(),
        p_use_by_default: useByDefault,
      }),
    ) as UserApiKey;
  }

  async deleteUserApiKey(provider: AiProvider): Promise<void> {
    must(await sb().rpc('delete_user_api_key', { p_provider: provider }));
  }

  async setUserApiKeyDefault(provider: AiProvider, useByDefault: boolean): Promise<UserApiKey> {
    return must(
      await sb().rpc('set_user_api_key_default', {
        p_provider: provider,
        p_use_by_default: useByDefault,
      }),
    ) as UserApiKey;
  }

  async validateUserApiKey(provider: AiProvider): Promise<{ valid: boolean; reason?: string | null; last_validated_at?: string | null }> {
    return must(await sb().rpc('validate_user_api_key', { p_provider: provider })) as {
      valid: boolean;
      reason?: string | null;
      last_validated_at?: string | null;
    };
  }

  // ---------- platform-level System Admin (Issue #33) ----------

  async isSystemAdmin(): Promise<boolean> {
    try {
      return Boolean(must(await sb().rpc('is_system_admin')));
    } catch {
      return false;
    }
  }

  async getSystemAdminOverview(): Promise<SystemAdminOverview> {
    return must(await sb().rpc('system_admin_overview')) as SystemAdminOverview;
  }

  async listSystemAdminLogs(opts?: {
    eventType?: string;
    severity?: string;
    search?: string;
    limit?: number;
  }): Promise<AuditLogEntry[]> {
    const rows = must(
      await sb().rpc('system_admin_logs', {
        p_event_type: opts?.eventType || null,
        p_severity: opts?.severity || null,
        p_search: opts?.search || null,
        p_limit: opts?.limit ?? 100,
      }),
    ) as AuditLogEntry[] | null;
    return rows ?? [];
  }

  async listAiPromptTemplates(stage?: string): Promise<AiPromptTemplate[]> {
    const rows = must(
      await sb().rpc('system_admin_list_prompts', { p_stage: stage || null }),
    ) as AiPromptTemplate[] | null;
    return rows ?? [];
  }

  async saveAiPromptTemplate(input: {
    stage: AiPromptTemplate['stage'];
    provider: AiPromptTemplate['provider'];
    body: string;
    changelog?: string;
    activate?: boolean;
  }): Promise<AiPromptTemplate> {
    return must(
      await sb().rpc('system_admin_save_prompt', {
        p_stage: input.stage,
        p_provider: input.provider,
        p_body: input.body,
        p_changelog: input.changelog ?? null,
        p_activate: input.activate ?? true,
      }),
    ) as AiPromptTemplate;
  }

  async activateAiPromptTemplate(promptId: string): Promise<AiPromptTemplate> {
    return must(
      await sb().rpc('system_admin_activate_prompt', { p_prompt_id: promptId }),
    ) as AiPromptTemplate;
  }

  async listSystemAdminJobs(status?: string, limit = 50): Promise<ResearchJobEntry[]> {
    const rows = must(
      await sb().rpc('system_admin_list_jobs', { p_status: status || null, p_limit: limit }),
    ) as ResearchJobEntry[] | null;
    return rows ?? [];
  }

  async cancelOrRequeueJob(runId: string, action: 'cancel' | 'requeue', reason: string): Promise<void> {
    must(
      await sb().rpc('system_admin_cancel_or_requeue_job', {
        p_run_id: runId,
        p_action: action,
        p_reason: reason,
      }),
    );
  }

  async setTreeSuspension(treeId: string, suspend: boolean, reason: string): Promise<void> {
    must(
      await sb().rpc('system_admin_set_tree_suspension', {
        p_tree_id: treeId,
        p_suspend: suspend,
        p_reason: reason,
      }),
    );
  }

  async setUserSuspension(userId: string, suspend: boolean, reason: string): Promise<void> {
    must(
      await sb().rpc('system_admin_set_user_suspension', {
        p_user_id: userId,
        p_suspend: suspend,
        p_reason: reason,
      }),
    );
  }

  async systemAdminRevokeInvite(code: string, reason: string): Promise<void> {
    must(await sb().rpc('system_admin_revoke_invite', { p_code: code, p_reason: reason }));
  }

  async setTreeQuota(treeId: string, quotaMb: number | null, reason: string): Promise<void> {
    must(
      await sb().rpc('system_admin_set_tree_quota', {
        p_tree_id: treeId,
        p_quota_mb: quotaMb,
        p_reason: reason,
      }),
    );
  }

  async takedownTree(treeId: string, reason: string): Promise<void> {
    must(await sb().rpc('system_admin_takedown_tree', { p_tree_id: treeId, p_reason: reason }));
  }

  async gdprPurgeUserKeys(userId: string, reason: string): Promise<void> {
    must(await sb().rpc('system_admin_gdpr_purge_user_keys', { p_user_id: userId, p_reason: reason }));
  }

  // ---------- Background Worker Alerts & Sweeper (Issue #37) ----------

  async listWorkerAlerts(unresolvedOnly = true, limit = 50): Promise<WorkerAlertEntry[]> {
    const rows = must(
      await sb().rpc('system_admin_list_alerts', {
        p_unresolved_only: unresolvedOnly,
        p_limit: limit,
      }),
    ) as WorkerAlertEntry[] | null;
    return rows ?? [];
  }

  async resolveWorkerAlert(alertId: string): Promise<void> {
    must(await sb().rpc('system_admin_resolve_alert', { p_alert_id: alertId }));
  }

  async sweepStuckJobs(staleSeconds = 120): Promise<{ swept_count: number; requeued_count: number; failed_count: number }> {
    return must(await sb().rpc('system_admin_sweep_stuck_jobs', { p_stale_seconds: staleSeconds })) as {
      swept_count: number;
      requeued_count: number;
      failed_count: number;
    };
  }

  // ---------- Cloud AI Research Runner & Private Proposals (Issue #26) ----------

  async listMyResearchRuns(treeId: string = this.activeTreeId): Promise<ResearchJobEntry[]> {
    const uid = await this.userId();
    if (!uid) return [];
    try {
      return must(
        await sb()
          .from('research_runs')
          .select('*')
          .eq('tree_id', treeId)
          .eq('created_by', uid)
          .order('created_at', { ascending: false })
          .limit(30),
      ) as ResearchJobEntry[];
    } catch {
      return [];
    }
  }

  async startResearchRun(input: {
    scope: 'person' | 'branch' | 'tree';
    personId?: string | null;
    provider: AiProvider;
    treeId?: string;
  }): Promise<ResearchJobEntry> {
    const run = must(
      await sb().rpc('start_research_run', {
        p_tree_id: input.treeId ?? this.activeTreeId,
        p_scope: input.scope,
        p_person_id: input.personId ?? null,
        p_provider: input.provider,
      }),
    ) as ResearchJobEntry;
    // Best-effort trigger of the Edge Function worker (non-blocking if local/offline)
    sb().functions.invoke('research-worker', { body: { run_id: run.id } }).catch(() => undefined);
    return run;
  }

  async stopResearchRun(runId: string): Promise<ResearchJobEntry> {
    return must(await sb().rpc('stop_research_run', { p_run_id: runId })) as ResearchJobEntry;
  }

  async listMyResearchProposals(treeId: string = this.activeTreeId): Promise<ResearchProposalEntry[]> {
    const uid = await this.userId();
    if (!uid) return [];
    try {
      return must(
        await sb()
          .from('research_proposals')
          .select('*')
          .eq('tree_id', treeId)
          .eq('created_by', uid)
          .neq('status', 'dismissed')
          .order('created_at', { ascending: false })
          .limit(100),
      ) as ResearchProposalEntry[];
    } catch {
      return [];
    }
  }

  async submitProposalAsSuggestion(proposalId: string): Promise<{ proposal_id: string; suggestion_id: string }> {
    return must(
      await sb().rpc('submit_research_proposal_as_suggestion', { p_proposal_id: proposalId }),
    ) as { proposal_id: string; suggestion_id: string };
  }

  async dismissResearchProposal(proposalId: string): Promise<void> {
    must(await sb().rpc('dismiss_research_proposal', { p_proposal_id: proposalId }));
  }

  // ---------- Privacy Access Logs & Self-Service GDPR Deletion (Issue #31) ----------

  async recordPrivacyAccess(
    action: 'living_data_view' | 'tree_export' | 'cross_tree_check',
    details: Record<string, unknown> = {},
    treeId: string = this.activeTreeId,
  ): Promise<void> {
    try {
      await sb().rpc('record_privacy_access', {
        p_tree_id: treeId,
        p_action: action,
        p_details: details,
      });
    } catch {
      // Best-effort logging so user workflows never fail offline or for guests
    }
  }

  async listPrivacyAccessLogs(treeId: string = this.activeTreeId, limit = 50): Promise<PrivacyAccessLog[]> {
    const rows = must(
      await sb().rpc('list_privacy_access_logs', {
        p_tree_id: treeId,
        p_limit: limit,
      }),
    ) as PrivacyAccessLog[] | null;
    return rows ?? [];
  }

  /** Best-effort recursive removal of all Storage objects under `trees/<treeId>/` via Storage API. */
  private async removeTreeStorageObjects(treeId: string): Promise<void> {
    const prefix = `trees/${treeId}`;
    const queue = [prefix];
    const files: string[] = [];
    while (queue.length) {
      const dir = queue.shift()!;
      const { data } = await sb().storage.from('photos').list(dir, { limit: 500 });
      for (const item of data ?? []) {
        const full = `${dir}/${item.name}`;
        if (item.id) files.push(full);
        else queue.push(full);
      }
    }
    for (const part of chunks(files, 100)) {
      await sb().storage.from('photos').remove(part).catch(() => undefined);
    }
  }

  async deleteMyTree(treeId: string): Promise<{ tree_id: string; storage_paths: string[] }> {
    await this.removeTreeStorageObjects(treeId).catch(() => undefined);
    return must(await sb().rpc('delete_my_tree', { p_tree_id: treeId })) as {
      tree_id: string;
      storage_paths: string[];
    };
  }

  async deleteMyAccount(): Promise<{ deleted_trees: number; storage_paths: string[]; purged_keys: number }> {
    const myTrees = await this.listMyTrees().catch(() => []);
    for (const tr of myTrees) {
      if (tr.role === 'owner') {
        await this.removeTreeStorageObjects(tr.tree_id).catch(() => undefined);
      }
    }
    return must(await sb().rpc('delete_my_account')) as {
      deleted_trees: number;
      storage_paths: string[];
      purged_keys: number;
    };
  }

  /** Adds research findings that are not in the cloud yet, after the existing ones. Never touches the tree. */
  async addFindings(findings: Finding[], startPos: number, onProgress?: (msg: string) => void): Promise<void> {
    const ready = await this.storeInlineFiles(findings, onProgress);
    const treeId = this.activeTreeId;
    const rows = ready.map((f, i) => ({ id: f.id, tree_id: treeId, data: { ...f, _pos: startPos + i } }));
    for (const part of chunks(rows, 200)) must(await sb().from('findings').upsert(part, { ignoreDuplicates: true }));
  }

  /**
   * A rejected photo/document finding: delete its file from Storage and keep the finding without it,
   * so rejected research takes no space. Returns the finding as now stored.
   */
  async dropFindingFile(f: Finding, url: string): Promise<Finding> {
    const marker = '/storage/v1/object/public/photos/';
    const at = url.indexOf(marker);
    if (at >= 0) {
      const removed = must(await sb().storage.from('photos').remove([decodeURIComponent(url.slice(at + marker.length).split('?')[0])]));
      // without permission Storage deletes nothing and reports no error: keep the finding as it was
      if (!removed?.length) throw new Error('file not deleted (storage policy missing?)');
    }
    const value = f.field === 'photo' ? '' : { ...(f.value as object), url: '' };
    const { data } = must(await sb().from('findings').select('data').eq('id', f.id).single()) as unknown as { data: Finding };
    const next = { ...data, value } as Finding;
    must(await sb().from('findings').update({ data: next }).eq('id', f.id));
    return next;
  }

  // ---------- one-time move from the local prototype ----------

  async importAll(
    data: FamilyData,
    findings: Finding[],
    decisions: Record<string, DecisionRecord>,
    onProgress: (msg: string) => void,
  ): Promise<void> {
    const uid = await this.userId();
    const now = new Date().toISOString();
    // photos uploaded in the prototype are stored inline; move them to Storage
    const people: Record<string, Person> = {};
    const inline = Object.values(data.people).filter((p) => p.photo?.startsWith('data:'));
    let done = 0;
    for (const p of Object.values(data.people)) {
      let photo = p.photo;
      if (photo?.startsWith('data:')) {
        onProgress(`📷 ${++done}/${inline.length}`);
        photo = await this.uploadPhoto(p.id, await dataUrlToBlob(photo));
      }
      people[p.id] = { ...p, photo };
    }
    const treeId = this.activeTreeId;
    const rows = <T extends { id: string }>(m: Record<string, T>) =>
      Object.values(m).map((v) => ({ id: v.id, tree_id: treeId, data: v, updated_at: now, updated_by: uid }));
    const peopleRows = rows(people);
    for (const [i, part] of chunks(peopleRows, 200).entries()) {
      onProgress(`👤 ${Math.min((i + 1) * 200, peopleRows.length)}/${peopleRows.length}`);
      must(await sb().from('people').upsert(part));
    }
    for (const part of chunks(rows(data.unions), 200)) must(await sb().from('unions').upsert(part));
    const ready = await this.storeInlineFiles(findings, onProgress);
    onProgress(`🔎 ${ready.length}`);
    const findingRows = ready.map((f, i) => ({ id: f.id, tree_id: treeId, data: { ...f, _pos: i } }));
    for (const part of chunks(findingRows, 200)) must(await sb().from('findings').upsert(part));
    const decisionRows = Object.entries(decisions).map(([finding_id, record]) => ({
      finding_id,
      tree_id: treeId,
      record,
      decided_at: now,
    }));
    for (const part of chunks(decisionRows, 200)) must(await sb().from('finding_decisions').upsert(part));
    this.snapshot = { people, unions: data.unions };
  }

  // ---------- Cross-Tree Connections (Issue #28) ----------

  async listTreeConnections(treeId: string = this.activeTreeId): Promise<TreeConnectionEntry[]> {
    const res = await sb().rpc('list_tree_connections', { p_tree_id: treeId });
    if (res.error) return [];
    return (res.data as TreeConnectionEntry[]) ?? [];
  }

  async decideTreeConnection(
    connectionId: string,
    decision: 'approve' | 'reject' | 'disconnect',
    treeId: string = this.activeTreeId,
  ): Promise<{ id: string; status: string }> {
    return must(
      await sb().rpc('decide_tree_connection', {
        p_connection_id: connectionId,
        p_tree_id: treeId,
        p_decision: decision,
      }),
    ) as { id: string; status: string };
  }

  async getLinkedTreeBranches(treeId: string = this.activeTreeId): Promise<LinkedTreeBranchesPayload> {
    const res = await sb().rpc('get_linked_tree_branches', { p_tree_id: treeId });
    if (res.error || !res.data) return { links: [], branches: [] };
    return res.data as LinkedTreeBranchesPayload;
  }

  // ---------- AI File Upload & Smart Proposals (Issue #86) ----------

  async checkStagingUploadQuota(
    fileBytes: number,
    mimeType: string,
    treeId: string = this.activeTreeId,
  ): Promise<TreeStorageQuotaInfo> {
    return must(
      await sb().rpc('check_staging_upload_quota', {
        p_tree_id: treeId,
        p_file_bytes: fileBytes,
        p_mime_type: mimeType,
      }),
    ) as TreeStorageQuotaInfo;
  }

  async createFileUploadSession(input: {
    provider: AiProvider;
    focusPersonId?: string | null;
    contextNote?: string | null;
    treeId?: string;
  }): Promise<FileUploadSessionRow> {
    return must(
      await sb().rpc('create_file_upload_session', {
        p_tree_id: input.treeId ?? this.activeTreeId,
        p_provider: input.provider,
        p_focus_person_id: input.focusPersonId ?? null,
        p_context_note: input.contextNote ?? null,
      }),
    ) as FileUploadSessionRow;
  }

  async stageUploadFile(
    sessionId: string,
    file: File,
    treeId: string = this.activeTreeId,
  ): Promise<{ row: StagedUploadFileRow; quota: TreeStorageQuotaInfo }> {
    const uid = await this.userId();
    if (!uid) throw new Error('Authentication required');
    const mime = inferMimeType(file.name, file.type || '') || 'application/octet-stream';
    const quota = await this.checkStagingUploadQuota(file.size, mime, treeId);
    const path = storageStagingPath(treeId, uid, sessionId, file.name);
    must(
      await sb()
        .storage.from('upload_staging')
        .upload(path, file, { contentType: mime, upsert: false }),
    );
    const row = must(
      await sb()
        .from('staged_upload_files')
        .insert({
          session_id: sessionId,
          tree_id: treeId,
          created_by: uid,
          storage_path: path,
          file_name: file.name,
          mime_type: mime,
          size_bytes: file.size,
          status: 'staged',
          progress_pct: 10,
        })
        .select('*')
        .single(),
    ) as StagedUploadFileRow;
    return { row, quota };
  }

  async analyzeUploadSession(
    sessionId: string,
    opts?: { fileIds?: string[]; uiLang?: string },
  ): Promise<{ session_id: string; analyzed: number; proposals: number }> {
    const { data, error } = await sb().functions.invoke('analyze-upload', {
      body: {
        action: 'analyze',
        session_id: sessionId,
        file_ids: opts?.fileIds,
        ui_lang: opts?.uiLang ?? 'en',
      },
    });
    if (error) throw new Error(error.message);
    return (data ?? { session_id: sessionId, analyzed: 0, proposals: 0 }) as {
      session_id: string;
      analyzed: number;
      proposals: number;
    };
  }

  async loadUploadSession(sessionId: string): Promise<{
    session: FileUploadSessionRow | null;
    files: (StagedUploadFileRow & { signedUrl?: string })[];
    proposals: FileUploadProposalRow[];
  }> {
    const [sessRes, filesRes, propsRes] = await Promise.all([
      sb().from('file_upload_sessions').select('*').eq('id', sessionId).maybeSingle(),
      sb().from('staged_upload_files').select('*').eq('session_id', sessionId).order('created_at', { ascending: true }),
      sb().from('file_upload_proposals').select('*').eq('session_id', sessionId).order('created_at', { ascending: true }),
    ]);
    const session = must(sessRes) as FileUploadSessionRow | null;
    const rawFiles = (must(filesRes) as StagedUploadFileRow[]) ?? [];
    const proposals = (must(propsRes) as FileUploadProposalRow[]) ?? [];

    const files = await Promise.all(
      rawFiles.map(async (f) => {
        if (f.status === 'purged') return f;
        if (f.committed_public_url) return { ...f, signedUrl: f.committed_public_url };
        const { data } = await sb().storage.from('upload_staging').createSignedUrl(f.storage_path, 3600);
        return { ...f, signedUrl: data?.signedUrl };
      }),
    );

    return { session, files, proposals };
  }

  async promoteStagedFiles(
    sessionId: string,
    promotions: { file_id: string; target_person_id: string; kind: 'photo' | 'doc' }[],
  ): Promise<Record<string, string>> {
    if (promotions.length === 0) return {};
    const { data, error } = await sb().functions.invoke('analyze-upload', {
      body: {
        action: 'promote',
        session_id: sessionId,
        promotions,
      },
    });
    if (error) throw new Error(error.message);
    return ((data as { promoted?: Record<string, string> } | null)?.promoted) ?? {};
  }

  async markFileProposalsApplied(sessionId: string, proposalIds: string[]): Promise<void> {
    if (proposalIds.length > 0) {
      must(
        await sb()
          .from('file_upload_proposals')
          .update({ decision: 'applied', updated_at: new Date().toISOString() })
          .eq('session_id', sessionId)
          .in('id', proposalIds),
      );
    }
    must(
      await sb()
        .from('file_upload_sessions')
        .update({ status: 'completed', updated_at: new Date().toISOString() })
        .eq('id', sessionId),
    );
  }

  async submitFileProposalsAsSuggestion(
    sessionId: string,
    proposalIds: string[],
    summary: string,
    change: Change,
  ): Promise<{ suggestion_id: string; session_id: string }> {
    return must(
      await sb().rpc('submit_file_proposals_as_suggestion', {
        p_session_id: sessionId,
        p_proposal_ids: proposalIds,
        p_summary: summary,
        p_change: change,
      }),
    ) as { suggestion_id: string; session_id: string };
  }

  async discardFileUploadSession(sessionId: string): Promise<{ session_id: string; storage_paths: string[] }> {
    const res = must(
      await sb().rpc('discard_file_upload_session', { p_session_id: sessionId }),
    ) as { session_id: string; storage_paths?: string[] };
    const paths = Array.isArray(res.storage_paths) ? res.storage_paths.filter(Boolean) : [];
    for (const part of chunks(paths, 100)) {
      await sb().storage.from('upload_staging').remove(part).catch(() => undefined);
    }
    return { session_id: res.session_id, storage_paths: paths };
  }

  // ---------- Optional Public Memorial Pages (Issue #30) ----------

  async listTreeMemorials(treeId: string = this.activeTreeId): Promise<TreeMemorialRecord[]> {
    const data = must(await sb().rpc('list_tree_memorials', { p_tree_id: treeId }));
    return Array.isArray(data) ? (data as TreeMemorialRecord[]) : [];
  }

  async publishMemorialPage(personId: string, tribute?: string | null, treeId: string = this.activeTreeId): Promise<TreeMemorialRecord> {
    return must(
      await sb().rpc('publish_memorial_page', {
        p_tree_id: treeId,
        p_person_id: personId,
        p_tribute: tribute ?? null,
      }),
    ) as TreeMemorialRecord;
  }

  async unpublishMemorialPage(personId: string, treeId: string = this.activeTreeId): Promise<boolean> {
    return Boolean(
      must(
        await sb().rpc('unpublish_memorial_page', {
          p_tree_id: treeId,
          p_person_id: personId,
        }),
      ),
    );
  }

  async getPublicMemorial(treeId: string, personId: string): Promise<PublicMemorialData> {
    const data = must(
      await sb().rpc('get_public_memorial', {
        p_tree_id: treeId,
        p_person_id: personId,
      }),
    );
    return (data as PublicMemorialData) ?? { found: false };
  }

  // ---------- AI Calls Log & Live Status Inspector (Issue #103) ----------

  async listMyAiCalls(opts?: {
    status?: string;
    provider?: AiProvider | 'all';
    feature?: AiCallFeature | 'all';
    search?: string;
    treeId?: string | null;
    limit?: number;
    offset?: number;
  }): Promise<AiCallLogListResponse> {
    const empty: AiCallLogListResponse = {
      calls: [],
      summary: {
        active_count: 0,
        running_count: 0,
        retrying_count: 0,
        total_30d: 0,
        succeeded_30d: 0,
        failed_30d: 0,
        input_tokens_30d: 0,
        output_tokens_30d: 0,
        estimated_spend_usd_30d: 0,
      },
    };
    try {
      const data = must(
        await sb().rpc('list_my_ai_calls', {
          p_status: opts?.status && opts.status !== 'all' ? opts.status : null,
          p_provider: opts?.provider && opts.provider !== 'all' ? opts.provider : null,
          p_feature: opts?.feature && opts.feature !== 'all' ? opts.feature : null,
          p_search: opts?.search?.trim() || null,
          p_tree_id: opts?.treeId ?? null,
          p_limit: opts?.limit ?? 50,
          p_offset: opts?.offset ?? 0,
        }),
      ) as AiCallLogListResponse | null;
      if (!data) return empty;
      return {
        calls: (data.calls ?? []).map((c) => ({
          ...c,
          input_summary: stripDisallowedPromptFields(c.input_summary),
        })),
        summary: data.summary ?? empty.summary,
      };
    } catch {
      return empty;
    }
  }

  async getMyAiCallDetail(callId: string): Promise<AiCallLogEntry | null> {
    try {
      const data = must(await sb().rpc('get_my_ai_call_detail', { p_call_id: callId })) as AiCallLogEntry | null;
      if (!data) return null;
      return {
        ...data,
        input_summary: stripDisallowedPromptFields(data.input_summary),
      };
    } catch {
      return null;
    }
  }

  async getMyActiveAiCalls(): Promise<AiActiveCallsPayload> {
    try {
      const data = must(await sb().rpc('get_my_active_ai_calls')) as AiActiveCallsPayload | null;
      if (!data) return { count: 0, calls: [] };
      return {
        count: Number(data.count ?? 0),
        calls: (data.calls ?? []).map((c) => ({
          ...c,
          input_summary: stripDisallowedPromptFields(c.input_summary),
        })),
      };
    } catch {
      return { count: 0, calls: [] };
    }
  }

  subscribeMyAiCalls(userId: string, onChange: () => void): () => void {
    if (!supabase) return () => undefined;
    const channel = supabase
      .channel(`ai-call-logs-${userId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'ai_call_logs',
          filter: `user_id=eq.${userId}`,
        },
        () => {
          onChange();
        },
      )
      .subscribe();
    return () => {
      void supabase?.removeChannel(channel);
    };
  }
}

export const cloudStore = new CloudStore();
