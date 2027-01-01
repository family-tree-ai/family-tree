import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;

/**
 * Cloud mode: the family data lives in Supabase behind Google sign-in.
 * Local mode (VITE_BACKEND=local, or no Supabase settings): the old browser-only prototype.
 */
export const CLOUD = Boolean(url && key) && import.meta.env.VITE_BACKEND !== 'local';

export const supabase: SupabaseClient | null = CLOUD
  ? createClient(url!, key!, {
      // PKCE returns ?code=… in the query string, so it never collides with our #p=… links
      auth: { flowType: 'pkce', detectSessionInUrl: true, persistSession: true, autoRefreshToken: true },
    })
  : null;

/** Fixed UUID of Tree #1 (the initial migrated family tree). */
export const DEFAULT_TREE_ID = '00000000-0000-0000-0000-000000000001';

/** guest = not signed in, view only (never stored in the database) */
export type Role = 'guest' | 'pending' | 'viewer' | 'member' | 'admin';

export type InviteRole = 'viewer' | 'member' | 'admin';

export type TreeRole = 'viewer' | 'editor' | 'owner';
export type TreeVisibility = 'private' | 'public';

export interface TreeMembership {
  tree_id: string;
  name: string;
  slug: string | null;
  visibility: TreeVisibility;
  role: TreeRole;
  person_id: string | null;
  home_person_id: string | null;
}

export interface TreeMemberDetail {
  user_id: string;
  role: TreeRole;
  person_id: string | null;
  joined_at: string;
  display_name: string | null;
  email: string | null;
  avatar_url: string | null;
}

export interface TreeInvite {
  id: string;
  tree_id: string;
  code: string;
  email: string | null;
  role: TreeRole;
  person_id: string | null;
  max_uses: number | null;
  uses_count: number;
  expires_at: string | null;
  revoked_at: string | null;
  created_by: string | null;
  created_at: string;
}

export interface InvitePreview {
  valid: boolean;
  tree_id?: string;
  tree_name?: string;
  role?: TreeRole;
  person_count?: number;
  inviter_name?: string | null;
}

export interface UserApiKey {
  id: string;
  provider: 'anthropic' | 'openai' | 'gemini';
  key_hint: string | null;
  is_active: boolean;
  use_by_default: boolean;
  run_count: number;
  estimated_spend_usd: number;
  last_validated_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SystemAdminOverview {
  trees_total: number;
  trees_public: number;
  trees_private: number;
  users_total: number;
  users_last_7d: number;
  users_last_30d: number;
  research_runs_queued: number;
  research_runs_running: number;
  research_runs_completed: number;
  research_runs_failed: number;
  research_runs_cancelled: number;
  connections_suggested: number;
  connections_linked: number;
  connections_rejected: number;
  audit_logs_24h: number;
  errors_24h: number;
}

export interface AuditLogEntry {
  id: string;
  event_type: string;
  severity: 'info' | 'warn' | 'error';
  actor_user_id: string | null;
  tree_id: string | null;
  target_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface AiPromptTemplate {
  id: string;
  stage: 'planner' | 'extractor' | 'verifier' | 'connection_verifier';
  provider: 'default' | 'anthropic' | 'openai' | 'gemini';
  version: number;
  body: string;
  required_vars: string[];
  changelog: string | null;
  is_active: boolean;
  updated_by: string | null;
  created_at: string;
}

export interface ResearchJobEntry {
  id: string;
  tree_id: string;
  created_by: string;
  person_id: string | null;
  provider: string;
  model: string | null;
  scope?: 'person' | 'branch' | 'tree';
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  progress_pct?: number;
  activity_log?: { at: string; message: string }[];
  estimated_spend_usd?: number;
  attempt_count?: number;
  max_retries?: number;
  next_retry_at?: string | null;
  heartbeat_at?: string | null;
  deadline_at?: string | null;
  checkpoint_index?: number;
  total_steps?: number;
  input_tokens?: number;
  output_tokens?: number;
  error_message: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
}

export interface WorkerAlertEntry {
  id: string;
  job_type: 'research_run' | 'connection_matcher' | 'sweeper' | 'other';
  job_id: string | null;
  tree_id: string | null;
  severity: 'warn' | 'error' | 'critical';
  code: string;
  message: string;
  metadata: Record<string, unknown>;
  resolved_at: string | null;
  resolved_by: string | null;
  created_at: string;
}

export interface PrivacyAccessLog {
  id: string;
  tree_id: string;
  actor_user_id: string | null;
  actor_label: string;
  action: 'living_data_view' | 'tree_export' | 'cross_tree_check' | 'tree_deleted' | 'account_deleted';
  details: Record<string, unknown>;
  created_at: string;
}

export interface ResearchProposalEntry {
  id: string;
  run_id: string | null;
  tree_id: string;
  created_by: string;
  person_id: string | null;
  confidence_score: number | null;
  status: 'draft' | 'submitted' | 'dismissed';
  suggestion_id: string | null;
  proposal: {
    summary?: string;
    sourceTitle?: string;
    sourceUrl?: string;
    sourceQuote?: string;
    translation?: string;
    sourceCopyUrl?: string;
    change?: Record<string, unknown>;
  };
  created_at: string;
}

/** Map a per-tree membership role to the app's UI permission role. */
export function treeRoleToAppRole(role: TreeRole): Role {
  if (role === 'owner') return 'admin';
  if (role === 'editor') return 'member';
  return 'viewer';
}

/** Build a tree-scoped Storage object path under the `photos` bucket. */
export function storageObjectPath(
  treeId: string,
  kind: 'photo' | 'doc',
  personId: string,
  fileName: string,
  id: string = crypto.randomUUID(),
): string {
  const safePerson = personId.replace(/[^\w-]/g, '_') || 'unknown';
  if (kind === 'photo') {
    return `trees/${treeId}/${safePerson}/${id}.jpg`;
  }
  const ext = (fileName.match(/\.([a-z0-9]{1,5})$/i)?.[1] ?? 'bin').toLowerCase();
  return `trees/${treeId}/docs/${safePerson}/${id}.${ext}`;
}

/** Build a private tree-scoped + user-scoped staging Storage path under `upload_staging`. */
export function storageStagingPath(
  treeId: string,
  userId: string,
  sessionId: string,
  fileName: string,
  id: string = crypto.randomUUID(),
): string {
  const ext = (fileName.match(/\.([a-z0-9]{1,5})$/i)?.[1] ?? 'bin').toLowerCase();
  return `trees/${treeId}/${userId}/${sessionId}/${id}.${ext}`;
}

export interface TreeStorageQuotaInfo {
  allowed: boolean;
  used_objects: number;
  max_objects: number;
  used_bytes: number;
  max_bytes: number;
}

export interface FileUploadSessionRow {
  id: string;
  tree_id: string;
  created_by: string;
  provider: 'anthropic' | 'openai' | 'gemini';
  model: string | null;
  focus_person_id: string | null;
  context_note: string | null;
  status: 'uploading' | 'analyzing' | 'ready' | 'completed' | 'discarded' | 'failed';
  error_message: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export interface StagedUploadFileRow {
  id: string;
  session_id: string;
  tree_id: string;
  created_by: string;
  storage_path: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  status: 'staged' | 'analyzing' | 'ready' | 'committed' | 'purged' | 'failed';
  progress_pct: number;
  extracted_clues: Record<string, unknown>;
  error_message: string | null;
  committed_public_url: string | null;
  purged_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface FileUploadProposalRow {
  id: string;
  session_id: string;
  file_id: string;
  tree_id: string;
  created_by: string;
  proposal_kind: 'attach_document' | 'set_portrait' | 'attach_multi' | 'field_update' | 'new_person';
  target_person_ids: string[];
  confidence_score: number;
  title: string;
  reasoning: string;
  payload: Record<string, unknown>;
  decision: 'pending' | 'accepted' | 'skipped' | 'applied' | 'submitted';
  suggestion_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface PendingUser {
  email: string;
  role: InviteRole;
  person_id: string | null;
  invited_by: string | null;
  tree_id?: string;
  created_at: string;
}

export interface Profile {
  user_id: string;
  email: string | null;
  display_name: string | null;
  avatar_url: string | null;
  role: Role;
  person_id: string | null;
  claim: Record<string, string> | null;
  attempts: number;
  registered_at: string | null;
  preferred_lang?: 'en' | 'he' | 'fr' | 'es' | 'pt' | 'de' | 'ru' | 'ar' | 'ja' | 'zh' | null;
  notification_prefs?: {
    research_completed?: boolean;
    connection_match?: boolean;
    backup_reminders?: boolean;
  } | null;
  created_at: string;
}

export type TreeConnectionStatus =
  | 'suggested'
  | 'source_approved'
  | 'target_approved'
  | 'linked'
  | 'rejected'
  | 'disconnected';

export interface ConnectionPersonSnapshot {
  id: string;
  firstName: string;
  lastName: string;
  firstNameHe?: string | null;
  lastNameHe?: string | null;
  marriedName?: string | null;
  marriedNameHe?: string | null;
  nativeLang?: string | null;
  sex: string;
  birthDate?: string | null;
  birthPlace?: string | null;
  deathDate?: string | null;
  deathPlace?: string | null;
  spouses?: string[];
  children?: string[];
  parents?: string[];
}

export interface TreeConnectionEntry {
  id: string;
  status: TreeConnectionStatus;
  match_score: number | null;
  match_details: {
    reasons?: {
      kind: 'match' | 'difference';
      attribute: string;
      detail: string;
      weight: number;
    }[];
    sharedKeys?: string[];
    needsAiVerification?: boolean;
  };
  ai_verified: boolean;
  ai_verdict: { same_person?: boolean; confidence?: number; reason?: string } | null;
  my_side: 'source' | 'target';
  my_tree_id: string;
  my_tree_name: string;
  other_tree_id: string;
  other_tree_name: string;
  my_person_id: string;
  other_person_id: string;
  my_person: ConnectionPersonSnapshot | null;
  other_person: ConnectionPersonSnapshot | null;
  my_approved: boolean;
  other_approved: boolean;
  linked_at: string | null;
  disconnected_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface LinkedTreeBranch {
  connection_id: string;
  local_person_id: string;
  remote_tree_id: string;
  remote_tree_name: string;
  remote_person_id: string;
  people: Record<string, import('../types').Person>;
  unions: Record<string, import('../types').Union>;
}

export interface LinkedTreeBranchesPayload {
  links: {
    connection_id: string;
    local_person_id: string;
    remote_tree_id: string;
    remote_tree_name: string;
    remote_person_id: string;
  }[];
  branches: LinkedTreeBranch[];
}

export type {
  AiActiveCallsPayload,
  AiCallFeature,
  AiCallInputSummary,
  AiCallLogEntry,
  AiCallLogListResponse,
  AiCallLogSummary,
  AiCallStatus,
} from './aiCallLogs';
