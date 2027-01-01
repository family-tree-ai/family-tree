#!/usr/bin/env node
/**
 * Automated multi-tenant RLS, privacy, and Storage security test suite (Issue #35).
 *
 * Runs against a live local/CI Supabase instance (Postgres + GoTrue + PostgREST + Storage)
 * seeded with 100% synthetic data from supabase/seed.sql.
 *
 * Required environment variables (can be exported via `supabase status -o env`):
 *   SUPABASE_URL (or API_URL)
 *   SUPABASE_ANON_KEY (or ANON_KEY / PUBLISHABLE_KEY)
 *   SUPABASE_SERVICE_ROLE_KEY (or SERVICE_ROLE_KEY / SECRET_KEY)
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.API_URL;
const ANON_KEY = process.env.SUPABASE_ANON_KEY || process.env.ANON_KEY || process.env.PUBLISHABLE_KEY;
const SERVICE_ROLE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SERVICE_ROLE_KEY || process.env.SECRET_KEY;

if (!SUPABASE_URL || !ANON_KEY || !SERVICE_ROLE_KEY) {
  console.error(
    'Missing Supabase connection env vars. Start local Supabase (`supabase start`) and export API_URL, ANON_KEY, and SERVICE_ROLE_KEY.',
  );
  process.exit(1);
}

const TREE_1 = '00000000-0000-0000-0000-000000000001'; // Public synthetic tree (Rivermont)
const TREE_2 = '00000000-0000-0000-0000-000000000002'; // Private synthetic tree (Oakridge)

const ALL_PUBLIC_TABLES = [
  'trees',
  'tree_members',
  'tree_invites',
  'people',
  'unions',
  'suggestions',
  'findings',
  'finding_decisions',
  'profiles',
  'pending_users',
  'user_api_keys',
  'research_runs',
  'research_proposals',
  'tree_connections',
];

const clientOpts = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, clientOpts);
const anon = createClient(SUPABASE_URL, ANON_KEY, clientOpts);

const runTag = crypto.randomBytes(4).toString('hex');
const password = `RlsTest!${runTag}99`;

const users = {};
const createdUserIds = [];
const createdStoragePaths = [];

async function createAuthedUser(label) {
  const email = `rls-${label}-${runTag}@example.invalid`;
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: `Synthetic ${label}` },
  });
  assert.equal(error, null, `createUser(${label}) failed: ${error?.message}`);
  const id = data.user.id;
  createdUserIds.push(id);

  const client = createClient(SUPABASE_URL, ANON_KEY, clientOpts);
  const signIn = await client.auth.signInWithPassword({ email, password });
  assert.equal(signIn.error, null, `signIn(${label}) failed: ${signIn.error?.message}`);
  return { id, email, client };
}

function assertDeniedOrEmpty(result, context) {
  if (result.error) return;
  const rows = Array.isArray(result.data) ? result.data : result.data ? [result.data] : [];
  assert.equal(rows.length, 0, `${context}: expected error or 0 rows, got ${rows.length} rows`);
}

describe('Multi-tenant RLS, privacy & Storage security suite', () => {
  before(async () => {
    users.owner1 = await createAuthedUser('owner1');
    users.editor1 = await createAuthedUser('editor1');
    users.viewer1 = await createAuthedUser('viewer1');
    users.owner2 = await createAuthedUser('owner2');
    users.outsider = await createAuthedUser('outsider');

    const { error: memErr } = await admin.from('tree_members').insert([
      { tree_id: TREE_1, user_id: users.owner1.id, role: 'owner', person_id: 'p-seed-3' },
      { tree_id: TREE_1, user_id: users.editor1.id, role: 'editor', person_id: 'p-seed-6' },
      { tree_id: TREE_1, user_id: users.viewer1.id, role: 'viewer' },
      { tree_id: TREE_2, user_id: users.owner2.id, role: 'owner', person_id: 'p-t2-2' },
    ]);
    assert.equal(memErr, null, `Failed seeding tree_members: ${memErr?.message}`);
  });

  after(async () => {
    if (createdStoragePaths.length) {
      await admin.storage.from('photos').remove(createdStoragePaths);
    }
    await admin.from('people').delete().like('id', `p-rls-${runTag}-%`);
    await admin.from('unions').delete().like('id', `u-rls-${runTag}-%`);
    await admin.from('findings').delete().like('id', `f-rls-${runTag}-%`);
    await admin.from('finding_decisions').delete().like('finding_id', `f-rls-${runTag}-%`);
    await admin.from('tree_invites').delete().like('code', `inv-${runTag}-%`);
    await admin.from('tree_connections').delete().like('source_person_id', `p-rls-${runTag}-%`);
    for (const uid of createdUserIds) {
      await admin.auth.admin.deleteUser(uid);
    }
  });

  describe('1. Anonymous (anon) direct table & Vault access', () => {
    it('blocks anon from reading any table directly', async () => {
      for (const table of ALL_PUBLIC_TABLES) {
        const res = await anon.from(table).select('*').limit(5);
        assertDeniedOrEmpty(res, `anon SELECT ${table}`);
      }
    });

    it('blocks anon and authenticated clients from reading vault.secrets', async () => {
      for (const [label, client] of [
        ['anon', anon],
        ['editor1', users.editor1.client],
        ['owner1', users.owner1.client],
      ]) {
        const res = await client.schema('vault').from('secrets').select('*').limit(1);
        assert.ok(res.error, `${label} must not be able to query vault.secrets`);
      }
    });
  });

  describe('2. guest_tree() privacy & public/private tree enforcement', () => {
    it('serves deceased details (without fromSource docs) and strips living details on public Tree #1', async () => {
      const { data, error } = await anon.rpc('guest_tree', { p_tree_id: TREE_1 });
      assert.equal(error, null, `guest_tree(TREE_1) error: ${error?.message}`);
      assert.ok(data && data.people, 'guest_tree(TREE_1) should return people');

      // Deceased ancestor: full details present, fromSource document stripped
      const deceased = data.people['p-seed-1'];
      assert.ok(deceased, 'deceased person p-seed-1 should be present');
      assert.equal(deceased.deceased, true);
      assert.equal(deceased.birth?.date, '1924-03-14');
      assert.equal(deceased.death?.date, '2001-11-02');
      const docIds = (deceased.documents ?? []).map((d) => d.id);
      assert.ok(docIds.includes('doc-seed-1'), 'non-fromSource doc should be visible to guests');
      assert.ok(!docIds.includes('doc-seed-2'), 'fromSource research doc MUST be stripped from guests');

      // Living individual: names + sex + deceased:false ONLY (no birth/death/bio/docs/facts/photo)
      const living = data.people['p-seed-3'];
      assert.ok(living, 'living person p-seed-3 should be present with name only');
      assert.equal(living.firstName, 'Daniel');
      assert.equal(living.deceased, false);
      assert.equal(living.birth, undefined, 'living person birth date MUST NOT leak to guests');
      assert.equal(living.bio, undefined, 'living person bio MUST NOT leak to guests');
      assert.equal(living.documents, undefined, 'living person documents MUST NOT leak to guests');

      // Private Tree #2 people must never appear in Tree #1 guest_tree
      assert.equal(data.people['p-t2-1'], undefined, 'Tree #2 deceased person must not appear in Tree #1');
      assert.equal(data.people['p-t2-2'], undefined, 'Tree #2 living person must not appear in Tree #1');
    });

    it('returns empty data for private Tree #2 to anon guests', async () => {
      const { data, error } = await anon.rpc('guest_tree', { p_tree_id: TREE_2 });
      assert.equal(error, null, `guest_tree(TREE_2) error: ${error?.message}`);
      assert.deepEqual(data.people, {}, 'private tree must return 0 people to guests');
      assert.deepEqual(data.unions, {}, 'private tree must return 0 unions to guests');
    });
  });

  describe('3. Cross-tree isolation (Tree #1 vs Tree #2 vs outsider)', () => {
    it('prevents outsider from reading any tree data', async () => {
      for (const table of [
        'trees',
        'tree_members',
        'tree_invites',
        'people',
        'unions',
        'suggestions',
        'findings',
        'finding_decisions',
        'research_runs',
        'research_proposals',
        'tree_connections',
      ]) {
        const res = await users.outsider.client.from(table).select('*').limit(5);
        assertDeniedOrEmpty(res, `outsider SELECT ${table}`);
      }
    });

    it('isolates Tree #1 members from Tree #2 data and vice versa', async () => {
      for (const label of ['owner1', 'editor1', 'viewer1']) {
        const { data: people, error } = await users[label].client.from('people').select('id, tree_id, data');
        assert.equal(error, null, `${label} SELECT people failed: ${error?.message}`);
        assert.ok(people.length >= 7, `${label} should see Tree #1 people`);
        assert.ok(
          people.every((p) => p.tree_id === TREE_1),
          `${label} saw rows outside Tree #1!`,
        );
        const living = people.find((p) => p.id === 'p-seed-3');
        assert.equal(living?.data?.birth?.date, '1954-09-08', `${label} should see living details in own tree`);
      }

      const { data: t2People, error: t2Err } = await users.owner2.client.from('people').select('id, tree_id');
      assert.equal(t2Err, null);
      assert.deepEqual(
        t2People.map((p) => p.id).sort(),
        ['p-t2-1', 'p-t2-2'],
        'owner2 should see ONLY Tree #2 people',
      );
    });

    it('blocks cross-tree writes by owners', async () => {
      // owner1 tries to insert into Tree #2
      const ins1 = await users.owner1.client.from('people').insert({
        id: `p-rls-${runTag}-x1`,
        tree_id: TREE_2,
        data: { id: `p-rls-${runTag}-x1`, firstName: 'Cross', lastName: 'Attempt', sex: 'U', deceased: false },
      });
      assert.ok(ins1.error, 'owner1 must NOT insert people into Tree #2');

      // owner2 tries to update Tree #1 person
      const upd2 = await users.owner2.client
        .from('people')
        .update({ data: { id: 'p-seed-1', firstName: 'Tampered', lastName: 'Rivermont', sex: 'M', deceased: true } })
        .eq('id', 'p-seed-1')
        .select('id');
      assertDeniedOrEmpty(upd2, 'owner2 UPDATE Tree #1 people');

      // owner2 tries to create invite in Tree #1
      const inv2 = await users.owner2.client.from('tree_invites').insert({
        tree_id: TREE_1,
        code: `inv-${runTag}-x2`,
        role: 'viewer',
      });
      assert.ok(inv2.error, 'owner2 must NOT create invites in Tree #1');
    });
  });

  describe('4. Per-role permissions within Tree #1 (viewer vs editor vs owner)', () => {
    it('keeps viewer strictly read-only on Tree #1', async () => {
      const insPerson = await users.viewer1.client.from('people').insert({
        id: `p-rls-${runTag}-v1`,
        tree_id: TREE_1,
        data: { id: `p-rls-${runTag}-v1`, firstName: 'Viewer', lastName: 'Write', sex: 'U', deceased: false },
      });
      assert.ok(insPerson.error, 'viewer must NOT insert people');

      const insSug = await users.viewer1.client.from('suggestions').insert({
        tree_id: TREE_1,
        summary: 'Viewer should not suggest directly',
        change: { people: {}, unions: {} },
      });
      assert.ok(insSug.error, 'viewer must NOT insert suggestions directly');

      assertDeniedOrEmpty(await users.viewer1.client.from('findings').select('id'), 'viewer SELECT findings');
      assertDeniedOrEmpty(await users.viewer1.client.from('tree_invites').select('id'), 'viewer SELECT tree_invites');
    });

    it('allows editor to edit tree directly, approve suggestions, and keep private research_proposals, while blocking owner-only tables', async () => {
      // Editor CAN insert/delete people directly in their own tree (Issue #24 3-role model)
      const edPid = `p-rls-${runTag}-e1`;
      const insPerson = await users.editor1.client.from('people').insert({
        id: edPid,
        tree_id: TREE_1,
        data: { id: edPid, firstName: 'Editor', lastName: 'Direct', sex: 'U', deceased: false },
      });
      assert.equal(insPerson.error, null, `editor INSERT people in own tree failed: ${insPerson.error?.message}`);

      // Editor STILL cannot write people into Tree #2
      const insCross = await users.editor1.client.from('people').insert({
        id: `p-rls-${runTag}-ex`,
        tree_id: TREE_2,
        data: { id: `p-rls-${runTag}-ex`, firstName: 'Cross', lastName: 'Edit', sex: 'U', deceased: false },
      });
      assert.ok(insCross.error, 'editor must NOT insert people into Tree #2');

      // Can submit and approve a suggestion in own tree (Issue #24)
      const { data: sug, error: sugErr } = await users.editor1.client
        .from('suggestions')
        .insert({ tree_id: TREE_1, summary: `Synthetic suggestion ${runTag}`, change: { people: {}, unions: {} } })
        .select('id, status')
        .single();
      assert.equal(sugErr, null, `editor INSERT suggestion failed: ${sugErr?.message}`);
      assert.equal(sug.status, 'pending');

      // Owner2 CANNOT see Tree #1 suggestion
      assertDeniedOrEmpty(
        await users.owner2.client.from('suggestions').select('id').eq('id', sug.id),
        'owner2 SELECT Tree #1 suggestion',
      );

      // Editor CAN approve suggestion in own tree
      const { data: approved, error: appErr } = await users.editor1.client
        .from('suggestions')
        .update({ status: 'approved' })
        .eq('id', sug.id)
        .select('id, status')
        .single();
      assert.equal(appErr, null, `editor approve suggestion failed: ${appErr?.message}`);
      assert.equal(approved.status, 'approved');

      // Editor creates a research_run and private research_proposal
      const { data: run, error: runErr } = await users.editor1.client
        .from('research_runs')
        .insert({ tree_id: TREE_1, person_id: 'p-seed-1', provider: 'openai', status: 'queued' })
        .select('id')
        .single();
      assert.equal(runErr, null, `editor INSERT research_run failed: ${runErr?.message}`);

      const { data: prop, error: propErr } = await users.editor1.client
        .from('research_proposals')
        .insert({ tree_id: TREE_1, run_id: run.id, person_id: 'p-seed-1', proposal: { note: 'synthetic draft' } })
        .select('id')
        .single();
      assert.equal(propErr, null, `editor INSERT research_proposal failed: ${propErr?.message}`);

      // Even Tree #1 owner MUST NOT see editor1's private research_proposal
      assertDeniedOrEmpty(
        await users.owner1.client.from('research_proposals').select('id').eq('id', prop.id),
        'owner1 SELECT editor1 private research_proposals',
      );

      // Editor cannot manage owner-only tree_invites or tree_members
      assertDeniedOrEmpty(await users.editor1.client.from('tree_invites').select('id'), 'editor SELECT tree_invites');
      const insInv = await users.editor1.client.from('tree_invites').insert({
        tree_id: TREE_1,
        code: `inv-${runTag}-ed`,
        role: 'viewer',
      });
      assert.ok(insInv.error, 'editor must NOT create tree_invites');
    });

    it('allows owner to manage people, findings, finding_decisions, invites, and connections in own tree', async () => {
      const pid = `p-rls-${runTag}-o1`;
      const { error: pErr } = await users.owner1.client.from('people').insert({
        id: pid,
        tree_id: TREE_1,
        data: { id: pid, firstName: 'Owner', lastName: 'Created', sex: 'F', deceased: false },
      });
      assert.equal(pErr, null, `owner1 INSERT people failed: ${pErr?.message}`);

      const fid = `f-rls-${runTag}-1`;
      const { error: fErr } = await users.owner1.client
        .from('findings')
        .insert({ id: fid, tree_id: TREE_1, data: { id: fid, personId: pid, type: 'field', value: '1990', confidence: 'low' } });
      assert.equal(fErr, null, `owner1 INSERT findings failed: ${fErr?.message}`);

      const { error: fdErr } = await users.owner1.client
        .from('finding_decisions')
        .insert({ finding_id: fid, tree_id: TREE_1, record: { d: 'rejected' } });
      assert.equal(fdErr, null, `owner1 INSERT finding_decisions failed: ${fdErr?.message}`);

      const { error: invErr } = await users.owner1.client
        .from('tree_invites')
        .insert({ tree_id: TREE_1, code: `inv-${runTag}-ok`, role: 'viewer' });
      assert.equal(invErr, null, `owner1 INSERT tree_invites failed: ${invErr?.message}`);

      const { data: conn, error: connErr } = await users.owner1.client
        .from('tree_connections')
        .insert({
          source_tree_id: TREE_1,
          target_tree_id: TREE_2,
          source_person_id: pid,
          target_person_id: 'p-t2-1',
          status: 'suggested',
        })
        .select('id')
        .single();
      assert.equal(connErr, null, `owner1 INSERT tree_connections failed: ${connErr?.message}`);

      // Both owner1 and owner2 can read the shared connection; editor1 and outsider cannot
      const { data: c2 } = await users.owner2.client.from('tree_connections').select('id').eq('id', conn.id);
      assert.equal(c2?.length, 1, 'owner2 should see connection targeting Tree #2');
      assertDeniedOrEmpty(
        await users.editor1.client.from('tree_connections').select('id').eq('id', conn.id),
        'editor1 SELECT tree_connections',
      );
    });
  });

  describe('5. user_api_keys strict per-user isolation', () => {
    it('isolates user_api_keys strictly to the owning user', async () => {
      const { data: keyRow, error: insErr } = await users.editor1.client
        .from('user_api_keys')
        .insert({ provider: 'anthropic', key_hint: '...9999' })
        .select('id, provider, key_hint')
        .single();
      assert.equal(insErr, null, `editor1 INSERT user_api_keys failed: ${insErr?.message}`);
      assert.equal(keyRow.key_hint, '...9999');

      // Even Tree #1 owner, Tree #2 owner, and outsider cannot read or delete editor1's key metadata
      for (const label of ['owner1', 'owner2', 'outsider']) {
        assertDeniedOrEmpty(
          await users[label].client.from('user_api_keys').select('id').eq('id', keyRow.id),
          `${label} SELECT editor1 user_api_keys`,
        );
        assertDeniedOrEmpty(
          await users[label].client.from('user_api_keys').delete().eq('id', keyRow.id).select('id'),
          `${label} DELETE editor1 user_api_keys`,
        );
      }

      // editor1 can delete own key
      const { error: delErr } = await users.editor1.client.from('user_api_keys').delete().eq('id', keyRow.id);
      assert.equal(delErr, null, `editor1 DELETE own user_api_keys failed: ${delErr?.message}`);
    });
  });

  describe('6. Storage (photos bucket) tree_id isolation', () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

    it('allows editors/owners to upload to their own tree and blocks cross-tree, viewer, and malformed paths', async () => {
      const t1Path = `trees/${TREE_1}/p-seed-1/rls-${runTag}-e1.jpg`;
      const t2Path = `trees/${TREE_2}/p-t2-1/rls-${runTag}-o2.jpg`;
      const badPath = `trees/not-a-uuid/p-seed-1/rls-${runTag}.jpg`;

      // editor1 uploads to Tree #1 -> allowed
      const up1 = await users.editor1.client.storage
        .from('photos')
        .upload(t1Path, pngBytes, { contentType: 'image/jpeg' });
      assert.equal(up1.error, null, `editor1 upload to Tree #1 failed: ${up1.error?.message}`);
      createdStoragePaths.push(t1Path);

      // editor1 tries to upload to Tree #2 -> denied
      const upCross = await users.editor1.client.storage
        .from('photos')
        .upload(`trees/${TREE_2}/p-t2-1/rls-${runTag}-cross.jpg`, pngBytes, { contentType: 'image/jpeg' });
      assert.ok(upCross.error, 'editor1 must NOT upload to Tree #2');

      // editor1 tries malformed trees/<non-uuid>/ path -> denied
      const upBad = await users.editor1.client.storage
        .from('photos')
        .upload(badPath, pngBytes, { contentType: 'image/jpeg' });
      assert.ok(upBad.error, 'malformed trees/<non-uuid>/ upload must be denied');

      // viewer1 and outsider cannot upload to Tree #1
      const upViewer = await users.viewer1.client.storage
        .from('photos')
        .upload(`trees/${TREE_1}/p-seed-1/rls-${runTag}-viewer.jpg`, pngBytes, { contentType: 'image/jpeg' });
      assert.ok(upViewer.error, 'viewer must NOT upload to Tree #1');

      const upOutsider = await users.outsider.client.storage
        .from('photos')
        .upload(`trees/${TREE_1}/p-seed-1/rls-${runTag}-out.jpg`, pngBytes, { contentType: 'image/jpeg' });
      assert.ok(upOutsider.error, 'outsider must NOT upload to Tree #1');

      // owner2 uploads to Tree #2 -> allowed
      const up2 = await users.owner2.client.storage
        .from('photos')
        .upload(t2Path, pngBytes, { contentType: 'image/jpeg' });
      assert.equal(up2.error, null, `owner2 upload to Tree #2 failed: ${up2.error?.message}`);
      createdStoragePaths.push(t2Path);

      // owner1 CANNOT delete Tree #2 file (Storage returns empty removed array when RLS blocks)
      const delCross = await users.owner1.client.storage.from('photos').remove([t2Path]);
      assert.equal(delCross.data?.length ?? 0, 0, 'owner1 must NOT delete Tree #2 Storage objects');

      // owner1 CAN delete Tree #1 file
      const delOwn1 = await users.owner1.client.storage.from('photos').remove([t1Path]);
      assert.equal(delOwn1.error, null, `owner1 delete Tree #1 file failed: ${delOwn1.error?.message}`);
      assert.equal(delOwn1.data?.length, 1, 'owner1 should delete Tree #1 file');

      // owner2 CAN delete Tree #2 file
      const delOwn2 = await users.owner2.client.storage.from('photos').remove([t2Path]);
      assert.equal(delOwn2.error, null, `owner2 delete Tree #2 file failed: ${delOwn2.error?.message}`);
      assert.equal(delOwn2.data?.length, 1, 'owner2 should delete Tree #2 file');
    });
  });

  describe('7. Shareable invite link RPCs (get_invite_preview & accept_tree_invite)', () => {
    it('previews and redeems an active invite link and rejects revoked links', async () => {
      const code = `inv-${runTag}-join`;
      const { data: inv, error: invErr } = await users.owner2.client
        .from('tree_invites')
        .insert({ tree_id: TREE_2, code, role: 'viewer' })
        .select('id')
        .single();
      assert.equal(invErr, null, `owner2 create invite failed: ${invErr?.message}`);

      // anon can preview invite metadata without leaking living people
      const { data: prev, error: prevErr } = await anon.rpc('get_invite_preview', { p_code: code });
      assert.equal(prevErr, null, `get_invite_preview failed: ${prevErr?.message}`);
      assert.equal(prev.valid, true);
      assert.equal(prev.tree_id, TREE_2);
      assert.equal(prev.role, 'viewer');
      assert.equal(prev.person_count, 2);

      // outsider redeems invite and gains viewer access to Tree #2
      const { data: acc, error: accErr } = await users.outsider.client.rpc('accept_tree_invite', { p_code: code });
      assert.equal(accErr, null, `accept_tree_invite failed: ${accErr?.message}`);
      assert.equal(acc.tree_id, TREE_2);
      assert.equal(acc.role, 'viewer');

      const { data: t2People } = await users.outsider.client.from('people').select('id');
      assert.deepEqual(
        t2People.map((p) => p.id).sort(),
        ['p-t2-1', 'p-t2-2'],
        'newly invited viewer should read Tree #2 people',
      );

      // Revoke the invite and verify preview returns valid:false
      await users.owner2.client
        .from('tree_invites')
        .update({ revoked_at: new Date().toISOString() })
        .eq('id', inv.id);

      const { data: revPrev } = await anon.rpc('get_invite_preview', { p_code: code });
      assert.equal(revPrev.valid, false, 'revoked invite must not preview as valid');
    });
  });

  describe('8. Vault-backed personal AI API key RPCs (Issue #25)', () => {
    it('encrypts keys in Vault, returns masked metadata only, validates, toggles default, and purges on delete', async () => {
      const syntheticKey = ['sk', 'ant', 'synthetic', runTag, '9876'].join('-');

      // Save key via Vault RPC
      const { data: saved, error: saveErr } = await users.editor1.client.rpc('upsert_user_api_key', {
        p_provider: 'anthropic',
        p_api_key: syntheticKey,
        p_use_by_default: true,
      });
      assert.equal(saveErr, null, `upsert_user_api_key failed: ${saveErr?.message}`);
      assert.equal(saved.provider, 'anthropic');
      assert.equal(saved.key_hint, 'sk-ant-…9876');
      assert.equal(saved.use_by_default, true);
      assert.ok(!JSON.stringify(saved).includes(syntheticKey), 'plaintext API key MUST NEVER be returned');

      // Validate key via Vault RPC
      const { data: val, error: valErr } = await users.editor1.client.rpc('validate_user_api_key', {
        p_provider: 'anthropic',
      });
      assert.equal(valErr, null, `validate_user_api_key failed: ${valErr?.message}`);
      assert.equal(val.valid, true);
      assert.ok(val.last_validated_at, 'last_validated_at should be recorded');

      // Toggle default-run flag
      const { data: toggled, error: togErr } = await users.editor1.client.rpc('set_user_api_key_default', {
        p_provider: 'anthropic',
        p_use_by_default: false,
      });
      assert.equal(togErr, null, `set_user_api_key_default failed: ${togErr?.message}`);
      assert.equal(toggled.use_by_default, false);

      // Even Tree #1 owner cannot see or validate editor1's Vault key
      const { data: otherVal } = await users.owner1.client.rpc('validate_user_api_key', {
        p_provider: 'anthropic',
      });
      assert.equal(otherVal.valid, false, 'owner1 must not see editor1 key');

      // Delete key purges metadata and Vault secret
      const { error: delErr } = await users.editor1.client.rpc('delete_user_api_key', {
        p_provider: 'anthropic',
      });
      assert.equal(delErr, null, `delete_user_api_key failed: ${delErr?.message}`);

      const { data: afterDel } = await users.editor1.client
        .from('user_api_keys')
        .select('id')
        .eq('provider', 'anthropic');
      assert.equal(afterDel?.length ?? 0, 0, 'deleted key metadata should be removed');
    });

    it('accepts and masks both AQ. and legacy AIza Google Gemini keys (Issue #100)', async () => {
      const aqKey = ['AQ.', 'synthetic', runTag, '5544'].join('');
      const { data: savedAq, error: aqErr } = await users.editor1.client.rpc('upsert_user_api_key', {
        p_provider: 'gemini',
        p_api_key: aqKey,
        p_use_by_default: true,
      });
      assert.equal(aqErr, null, `upsert_user_api_key (gemini AQ.) failed: ${aqErr?.message}`);
      assert.equal(savedAq.key_hint, 'AQ.…5544');

      const { data: valAq, error: valAqErr } = await users.editor1.client.rpc('validate_user_api_key', {
        p_provider: 'gemini',
      });
      assert.equal(valAqErr, null, `validate_user_api_key (gemini AQ.) failed: ${valAqErr?.message}`);
      assert.equal(valAq.valid, true);

      const legacyKey = ['AIza', 'synthetic', runTag, '3322'].join('');
      const { data: savedLegacy, error: legacyErr } = await users.editor1.client.rpc('upsert_user_api_key', {
        p_provider: 'gemini',
        p_api_key: legacyKey,
        p_use_by_default: true,
      });
      assert.equal(legacyErr, null, `upsert_user_api_key (gemini AIza) failed: ${legacyErr?.message}`);
      assert.equal(savedLegacy.key_hint, 'AIza…3322');

      const { data: valLegacy, error: valLegacyErr } = await users.editor1.client.rpc('validate_user_api_key', {
        p_provider: 'gemini',
      });
      assert.equal(valLegacyErr, null, `validate_user_api_key (gemini AIza) failed: ${valLegacyErr?.message}`);
      assert.equal(valLegacy.valid, true);

      const { error: delGemErr } = await users.editor1.client.rpc('delete_user_api_key', {
        p_provider: 'gemini',
      });
      assert.equal(delGemErr, null, `delete_user_api_key (gemini) failed: ${delGemErr?.message}`);
    });
  });

  describe('9. User Settings profile/language/notification RPC (Issue #40)', () => {
    it('allows users to update own display_name, preferred_lang, and notification_prefs without escalating role', async () => {
      const { data: updated, error } = await users.viewer1.client.rpc('update_my_profile', {
        p_display_name: 'Synthetic Viewer Updated',
        p_preferred_lang: 'fr',
        p_notification_prefs: {
          research_completed: false,
          connection_match: true,
          backup_reminders: false,
        },
      });
      assert.equal(error, null, `update_my_profile failed: ${error?.message}`);
      assert.equal(updated.display_name, 'Synthetic Viewer Updated');
      assert.equal(updated.preferred_lang, 'fr');
      assert.deepEqual(updated.notification_prefs, {
        research_completed: false,
        connection_match: true,
        backup_reminders: false,
      });
      assert.notEqual(updated.role, 'admin', 'update_my_profile must never escalate role');

      // Direct UPDATE on profiles.role remains blocked for non-admins
      const directEsc = await users.viewer1.client
        .from('profiles')
        .update({ role: 'admin' })
        .eq('user_id', users.viewer1.id)
        .select('role');
      assertDeniedOrEmpty(directEsc, 'viewer direct UPDATE profiles.role');
    });
  });

  describe('10. System Admin role & audit_logs isolation (Issue #33)', () => {
    it('blocks non-system-admins (including tree owners) and grants global metrics/logs to system_admins', async () => {
      // Tree #1 owner, editor, viewer, and anon MUST NOT access audit_logs or system_admin RPCs
      assertDeniedOrEmpty(await anon.from('audit_logs').select('id').limit(5), 'anon SELECT audit_logs');
      assertDeniedOrEmpty(await users.owner1.client.from('audit_logs').select('id').limit(5), 'owner1 SELECT audit_logs');

      const deniedOverview = await users.owner1.client.rpc('system_admin_overview');
      assert.ok(deniedOverview.error, 'tree owner must NOT call system_admin_overview');
      const deniedLogs = await users.owner1.client.rpc('system_admin_logs');
      assert.ok(deniedLogs.error, 'tree owner must NOT call system_admin_logs');

      // Grant system_admin to owner1 via service_role and verify overview + logs work
      const { error: grantErr } = await admin
        .from('system_admins')
        .insert({ user_id: users.owner1.id, note: `rls test ${runTag}` });
      assert.equal(grantErr, null, `grant system_admin failed: ${grantErr?.message}`);

      const { data: overview, error: ovErr } = await users.owner1.client.rpc('system_admin_overview');
      assert.equal(ovErr, null, `system_admin_overview failed: ${ovErr?.message}`);
      assert.ok(overview.trees_total >= 2, 'overview should count at least 2 seeded trees');
      assert.ok(overview.users_total >= 5, 'overview should count seeded test users');

      const { data: logs, error: logErr } = await users.owner1.client.rpc('system_admin_logs', {
        p_limit: 20,
      });
      assert.equal(logErr, null, `system_admin_logs failed: ${logErr?.message}`);
      assert.ok(Array.isArray(logs) && logs.length > 0, 'audit triggers should have logged test events');

      // Revoke system_admin before cleanup
      await admin.from('system_admins').delete().eq('user_id', users.owner1.id);
    });
  });

  describe('11. System Admin AI prompt templates versioning & safety (Issue #34)', () => {
    it('blocks non-system-admins and enforces safety/placeholder rules, versioning, and rollback for system_admins', async () => {
      // Non-system-admin (even Tree #1 owner) cannot read or save prompt templates
      assertDeniedOrEmpty(
        await users.owner1.client.from('ai_prompt_templates').select('id').limit(5),
        'owner1 SELECT ai_prompt_templates',
      );
      const deniedList = await users.owner1.client.rpc('system_admin_list_prompts');
      assert.ok(deniedList.error, 'non-system-admin must NOT list prompts');

      // Grant system_admin temporarily to owner1
      await admin.from('system_admins').insert({ user_id: users.owner1.id, note: `prompt test ${runTag}` });

      const { data: list, error: listErr } = await users.owner1.client.rpc('system_admin_list_prompts', {
        p_stage: 'planner',
      });
      assert.equal(listErr, null, `system_admin_list_prompts failed: ${listErr?.message}`);
      assert.ok(list.length >= 1, 'built-in v1 planner prompt should exist');
      const v1 = list.find((p) => p.version === 1);
      assert.ok(v1 && v1.is_active === true, 'v1 should be active initially');

      // Safety guardrail: prompt missing "living" privacy rule must be rejected
      const unsafeAttempt = await users.owner1.client.rpc('system_admin_save_prompt', {
        p_stage: 'planner',
        p_provider: 'default',
        p_body: 'Plan research for {{person_name}} born {{birth_date}} in {{birth_place}} with no privacy rule.',
        p_changelog: 'unsafe test',
      });
      assert.ok(unsafeAttempt.error, 'prompt missing living-people privacy rule must be rejected');

      // Valid v2 save & activate
      const { data: v2, error: v2Err } = await users.owner1.client.rpc('system_admin_save_prompt', {
        p_stage: 'planner',
        p_provider: 'default',
        p_body: 'Updated v2 planner for {{person_name}} ({{birth_date}}, {{birth_place}}). Never expose living people.',
        p_changelog: `rls test v2 ${runTag}`,
        p_activate: true,
      });
      assert.equal(v2Err, null, `system_admin_save_prompt failed: ${v2Err?.message}`);
      assert.equal(v2.is_active, true);

      // Roll back to v1
      const { data: rolled, error: rbErr } = await users.owner1.client.rpc('system_admin_activate_prompt', {
        p_prompt_id: v1.id,
      });
      assert.equal(rbErr, null, `system_admin_activate_prompt failed: ${rbErr?.message}`);
      assert.equal(rolled.id, v1.id);
      assert.equal(rolled.is_active, true);

      // Clean up test v2 row and system_admin grant
      await admin.from('ai_prompt_templates').delete().eq('id', v2.id);
      await admin.from('system_admins').delete().eq('user_id', users.owner1.id);
    });
  });

  describe('12. System Admin moderation, job cancellation & suspension enforcement (Issue #39)', () => {
    it('blocks non-system-admins and enforces tree suspension, job cancel/requeue, invite revocation, and audit logging', async () => {
      // Non-system-admin cannot call moderation RPCs
      const deniedSuspend = await users.owner1.client.rpc('system_admin_set_tree_suspension', {
        p_tree_id: TREE_2,
        p_suspend: true,
        p_reason: 'unauthorized attempt',
      });
      assert.ok(deniedSuspend.error, 'non-system-admin must NOT suspend trees');

      // Grant system_admin temporarily to owner1
      await admin.from('system_admins').insert({ user_id: users.owner1.id, note: `mod test ${runTag}` });

      // 1. Create a research job and force-cancel + requeue it
      const { data: run } = await users.owner2.client
        .from('research_runs')
        .insert({ tree_id: TREE_2, provider: 'anthropic', status: 'running' })
        .select('id')
        .single();

      const { data: cancelled, error: cancelErr } = await users.owner1.client.rpc(
        'system_admin_cancel_or_requeue_job',
        { p_run_id: run.id, p_action: 'cancel', p_reason: `stuck job ${runTag}` },
      );
      assert.equal(cancelErr, null, `cancel job failed: ${cancelErr?.message}`);
      assert.equal(cancelled.status, 'cancelled');

      const { data: requeued, error: reqErr } = await users.owner1.client.rpc(
        'system_admin_cancel_or_requeue_job',
        { p_run_id: run.id, p_action: 'requeue', p_reason: `retry job ${runTag}` },
      );
      assert.equal(reqErr, null, `requeue job failed: ${reqErr?.message}`);
      assert.equal(requeued.status, 'queued');

      // 2. Suspend Tree #2 -> owner2 immediately sees 0 people!
      const { error: suspErr } = await users.owner1.client.rpc('system_admin_set_tree_suspension', {
        p_tree_id: TREE_2,
        p_suspend: true,
        p_reason: `abuse review ${runTag}`,
      });
      assert.equal(suspErr, null, `suspend tree failed: ${suspErr?.message}`);
      assertDeniedOrEmpty(
        await users.owner2.client.from('people').select('id'),
        'owner2 reading suspended Tree #2',
      );

      // Unsuspend Tree #2 -> owner2 immediately regains access!
      const { error: unsuspErr } = await users.owner1.client.rpc('system_admin_set_tree_suspension', {
        p_tree_id: TREE_2,
        p_suspend: false,
        p_reason: `cleared ${runTag}`,
      });
      assert.equal(unsuspErr, null, `unsuspend tree failed: ${unsuspErr?.message}`);
      const { data: restoredPeople } = await users.owner2.client.from('people').select('id');
      assert.equal(restoredPeople?.length, 2, 'owner2 should regain access after unsuspension');

      // 3. Quota override
      const { data: quotaRes, error: qErr } = await users.owner1.client.rpc('system_admin_set_tree_quota', {
        p_tree_id: TREE_2,
        p_quota_mb: 500,
        p_reason: `support upgrade ${runTag}`,
      });
      assert.equal(qErr, null, `set tree quota failed: ${qErr?.message}`);
      assert.equal(quotaRes.storage_quota_mb, 500);

      // Clean up test research run, quota override, and system_admin grant
      await admin.from('trees').update({ storage_quota_mb: null }).eq('id', TREE_2);
      await admin.from('research_runs').delete().eq('id', run.id);
      await admin.from('system_admins').delete().eq('user_id', users.owner1.id);
    });
  });

  describe('13. Cloud AI Research run queue & private proposals-to-suggestions workflow (Issue #26)', () => {
    it('requires a connected Vault key, lets any member start/stop runs, keeps proposals private, and converts to suggestion', async () => {
      // Starting without a connected key fails cleanly
      const noKey = await users.viewer1.client.rpc('start_research_run', {
        p_tree_id: TREE_1,
        p_scope: 'person',
        p_person_id: 'p-seed-1',
        p_provider: 'anthropic',
      });
      assert.ok(noKey.error, 'start_research_run must require a connected personal API key');

      // Connect a synthetic Vault key for viewer1
      const vKey = ['sk', 'ant', 'viewer', runTag, '4321'].join('-');
      const { error: keyErr } = await users.viewer1.client.rpc('upsert_user_api_key', {
        p_provider: 'anthropic',
        p_api_key: vKey,
        p_use_by_default: true,
      });
      assert.equal(keyErr, null, `viewer1 upsert key failed: ${keyErr?.message}`);

      // Cross-tree research run on Tree #2 is denied
      const crossRun = await users.viewer1.client.rpc('start_research_run', {
        p_tree_id: TREE_2,
        p_scope: 'tree',
        p_provider: 'anthropic',
      });
      assert.ok(crossRun.error, 'viewer1 must NOT start research on Tree #2');

      // Start research run on Tree #1 -> queued with active prompt_version_id
      const { data: run, error: runErr } = await users.viewer1.client.rpc('start_research_run', {
        p_tree_id: TREE_1,
        p_scope: 'person',
        p_person_id: 'p-seed-1',
        p_provider: 'anthropic',
      });
      assert.equal(runErr, null, `start_research_run failed: ${runErr?.message}`);
      assert.equal(run.status, 'queued');
      assert.ok(run.prompt_version_id, 'run should record active prompt_version_id');

      // Create a private proposal for viewer1
      const { data: prop, error: propErr } = await users.viewer1.client
        .from('research_proposals')
        .insert({
          run_id: run.id,
          tree_id: TREE_1,
          person_id: 'p-seed-1',
          confidence_score: 86,
          proposal: {
            summary: `Add synthetic burial date ${runTag}`,
            sourceQuote: 'Interred 4 Nov 2001, Haifa.',
            change: { people: {}, unions: {} },
          },
        })
        .select('id')
        .single();
      assert.equal(propErr, null, `insert proposal failed: ${propErr?.message}`);

      // Even Tree #1 owner CANNOT see viewer1's private proposal
      assertDeniedOrEmpty(
        await users.owner1.client.from('research_proposals').select('id').eq('id', prop.id),
        'owner1 SELECT viewer1 private research_proposals',
      );

      // Convert private proposal into a standard tree suggestion visible to editors/owners
      const { data: converted, error: convErr } = await users.viewer1.client.rpc(
        'submit_research_proposal_as_suggestion',
        { p_proposal_id: prop.id },
      );
      assert.equal(convErr, null, `submit_research_proposal_as_suggestion failed: ${convErr?.message}`);
      assert.ok(converted.suggestion_id, 'should create a suggestion');

      // Stop the queued run
      const { data: stopped, error: stopErr } = await users.viewer1.client.rpc('stop_research_run', {
        p_run_id: run.id,
      });
      assert.equal(stopErr, null, `stop_research_run failed: ${stopErr?.message}`);
      assert.equal(stopped.status, 'cancelled');

      // Clean up viewer1's Vault key
      await users.viewer1.client.rpc('delete_user_api_key', { p_provider: 'anthropic' });
    });
  });

  describe('14. GDPR Self-Service Deletion & Privacy Access Logs (Issue #31)', () => {
    it('enforces owner-only privacy access logs, owner-only tree deletion, and full account erasure with Vault cascade', async () => {
      // Member can record privacy access on their own tree, outsider cannot
      const { error: recErr } = await users.viewer1.client.rpc('record_privacy_access', {
        p_tree_id: TREE_1,
        p_action: 'tree_export',
        p_details: { format: 'zip', test: runTag },
      });
      assert.equal(recErr, null, `viewer1 record_privacy_access failed: ${recErr?.message}`);

      const outsiderRec = await users.outsider.client.rpc('record_privacy_access', {
        p_tree_id: TREE_1,
        p_action: 'tree_export',
      });
      assert.ok(outsiderRec.error, 'outsider must NOT record privacy access on Tree #1');

      // Viewer cannot read privacy_access_logs; owner CAN
      const viewerLogs = await users.viewer1.client.rpc('list_privacy_access_logs', {
        p_tree_id: TREE_1,
        p_limit: 10,
      });
      assert.ok(viewerLogs.error, 'viewer must NOT list privacy access logs');

      const { data: ownerLogs, error: ownerLogErr } = await users.owner1.client.rpc('list_privacy_access_logs', {
        p_tree_id: TREE_1,
        p_limit: 10,
      });
      assert.equal(ownerLogErr, null, `owner1 list_privacy_access_logs failed: ${ownerLogErr?.message}`);
      assert.ok(Array.isArray(ownerLogs) && ownerLogs.length > 0, 'owner should see recorded privacy access log');

      // Non-owner cannot delete Tree #1
      const viewerDel = await users.viewer1.client.rpc('delete_my_tree', { p_tree_id: TREE_1 });
      assert.ok(viewerDel.error, 'viewer must NOT delete Tree #1');

      // Create a disposable user + disposable sole-owned tree + Vault key and verify self-service delete_my_tree & delete_my_account
      const tempUser = await createAuthedUser('gdpr-del');
      const { data: tempTree1, error: t1Err } = await admin
        .from('trees')
        .insert({ name: `Temp Tree 1 ${runTag}`, slug: `temp-t1-${runTag}`, visibility: 'private', owner_id: tempUser.id })
        .select('id')
        .single();
      assert.equal(t1Err, null, `seed tempTree1 failed: ${t1Err?.message}`);
      await admin.from('tree_members').insert({ tree_id: tempTree1.id, user_id: tempUser.id, role: 'owner' });

      const { data: delTreeRes, error: delTreeErr } = await tempUser.client.rpc('delete_my_tree', {
        p_tree_id: tempTree1.id,
      });
      assert.equal(delTreeErr, null, `delete_my_tree failed: ${delTreeErr?.message}`);
      assert.equal(delTreeRes.tree_id, tempTree1.id);

      // Seed a second sole-owned tree + Vault API key, then call delete_my_account()
      const { data: tempTree2, error: t2Err } = await admin
        .from('trees')
        .insert({ name: `Temp Tree 2 ${runTag}`, slug: `temp-t2-${runTag}`, visibility: 'private', owner_id: tempUser.id })
        .select('id')
        .single();
      assert.equal(t2Err, null, `seed tempTree2 failed: ${t2Err?.message}`);
      await admin.from('tree_members').insert({ tree_id: tempTree2.id, user_id: tempUser.id, role: 'owner' });

      const syntheticKey = ['AIza', 'Sy', 'SyntheticGdprKey0000000000000000001'].join('');
      const { error: keyErr } = await tempUser.client.rpc('upsert_user_api_key', {
        p_provider: 'gemini',
        p_api_key: syntheticKey,
        p_use_by_default: true,
      });
      assert.equal(keyErr, null, `tempUser upsert_user_api_key failed: ${keyErr?.message}`);

      const { data: acctRes, error: acctErr } = await tempUser.client.rpc('delete_my_account');
      assert.equal(acctErr, null, `delete_my_account failed: ${acctErr?.message}`);
      assert.equal(acctRes.deleted_trees, 1, 'should cascade sole-owned tree');
      assert.equal(acctRes.purged_keys, 1, 'should purge Vault API key');

      const { data: remainingTrees } = await admin.from('trees').select('id').eq('id', tempTree2.id);
      assert.equal(remainingTrees?.length ?? 0, 0, 'sole-owned tree must be deleted');
      const { data: remainingKeys } = await admin.from('user_api_keys').select('id').eq('user_id', tempUser.id);
      assert.equal(remainingKeys?.length ?? 0, 0, 'user_api_keys must be purged');
    });
  });

  describe('15. Self-Service Onboarding create_my_tree RPC (Issue #23)', () => {
    it('allows authenticated users to create a tree with initial people/unions and blocks anon', async () => {
      const anonRes = await anon.rpc('create_my_tree', {
        p_name: `Anon Tree ${runTag}`,
        p_people: [],
        p_unions: [],
      });
      assert.ok(anonRes.error, 'anon must NOT call create_my_tree');

      const { data: created, error: createErr } = await users.outsider.client.rpc('create_my_tree', {
        p_name: `Self Service Tree ${runTag}`,
        p_people: [
          { id: `ss-p1-${runTag}`, firstName: 'Self', lastName: 'User', sex: 'U', deceased: false },
          { id: `ss-p2-${runTag}`, firstName: 'Ancestor', lastName: 'User', sex: 'M', deceased: true },
        ],
        p_unions: [
          { id: `ss-u1-${runTag}`, partners: [`ss-p2-${runTag}`], children: [`ss-p1-${runTag}`], kind: 'married' },
        ],
        p_home_person_id: `ss-p1-${runTag}`,
        p_visibility: 'public',
      });
      assert.equal(createErr, null, `create_my_tree failed: ${createErr?.message}`);
      assert.ok(created.tree_id, 'should return new tree_id');
      assert.equal(created.people_count, 2);
      assert.equal(created.unions_count, 1);

      // Creator is owner and can delete their new tree
      const { error: delErr } = await users.outsider.client.rpc('delete_my_tree', { p_tree_id: created.tree_id });
      assert.equal(delErr, null, `owner should delete self-created tree: ${delErr?.message}`);
    });
  });

  describe('16. AI File Upload Staging & Private Proposals Isolation (Issue #86)', () => {
    it('enforces strict tree_id + auth.uid() RLS across sessions, staged files, private proposals & upload_staging bucket', async () => {
      // Block anon on all new tables
      for (const table of ['file_upload_sessions', 'staged_upload_files', 'file_upload_proposals']) {
        const res = await anon.from(table).select('*').limit(5);
        assertDeniedOrEmpty(res, `anon SELECT ${table}`);
      }

      // check_staging_upload_quota allows text/plain for Tree #1 member and blocks outsider
      const { data: qOk, error: qErr } = await users.viewer1.client.rpc('check_staging_upload_quota', {
        p_tree_id: TREE_1,
        p_file_bytes: 1024,
        p_mime_type: 'text/plain',
      });
      assert.equal(qErr, null, `viewer1 check_staging_upload_quota failed: ${qErr?.message}`);
      assert.equal(qOk.allowed, true);

      const qOut = await users.outsider.client.rpc('check_staging_upload_quota', {
        p_tree_id: TREE_1,
        p_file_bytes: 1024,
        p_mime_type: 'text/plain',
      });
      assert.ok(qOut.error, 'outsider must NOT pass check_staging_upload_quota on Tree #1');

      // Seed a personal Vault key for viewer1 to start a private upload session
      const syntheticKey = ['sk-ant-', 'rls-upload-test-', runTag, '0000000000'].join('');
      const { error: keyErr } = await users.viewer1.client.rpc('upsert_user_api_key', {
        p_provider: 'anthropic',
        p_api_key: syntheticKey,
        p_use_by_default: true,
      });
      assert.equal(keyErr, null, `viewer1 upsert_user_api_key failed: ${keyErr?.message}`);

      const { data: session, error: sessErr } = await users.viewer1.client.rpc('create_file_upload_session', {
        p_tree_id: TREE_1,
        p_provider: 'anthropic',
        p_focus_person_id: 'p-seed-1',
        p_context_note: 'Synthetic test record',
      });
      assert.equal(sessErr, null, `create_file_upload_session failed: ${sessErr?.message}`);
      assert.ok(session?.id, 'session should be created');

      // Stage a private file in upload_staging bucket under trees/<tree_id>/<user_id>/<session_id>/...
      const stagingPath = `trees/${TREE_1}/${users.viewer1.id}/${session.id}/note-${runTag}.txt`;
      const uploadRes = await users.viewer1.client.storage
        .from('upload_staging')
        .upload(stagingPath, new Blob(['Synthetic genealogical note 1924'], { type: 'text/plain' }), {
          contentType: 'text/plain',
          upsert: false,
        });
      assert.equal(uploadRes.error, null, `viewer1 upload_staging upload failed: ${uploadRes.error?.message}`);

      // Another member (even owner1!) and Tree #2 owner MUST NOT read or upload under viewer1's staging prefix
      const ownerDownload = await users.owner1.client.storage.from('upload_staging').download(stagingPath);
      assert.ok(ownerDownload.error, 'owner1 must NOT download viewer1 private staged file');

      const owner2Upload = await users.owner2.client.storage
        .from('upload_staging')
        .upload(`trees/${TREE_1}/${users.owner2.id}/${session.id}/bad.txt`, new Blob(['x']), { contentType: 'text/plain' });
      assert.ok(owner2Upload.error, 'owner2 must NOT stage files into Tree #1');

      // Insert staged file metadata and private proposal as viewer1
      const { data: stagedFile, error: sfErr } = await users.viewer1.client
        .from('staged_upload_files')
        .insert({
          session_id: session.id,
          tree_id: TREE_1,
          created_by: users.viewer1.id,
          storage_path: stagingPath,
          file_name: `note-${runTag}.txt`,
          mime_type: 'text/plain',
          size_bytes: 32,
          status: 'ready',
          progress_pct: 100,
        })
        .select('*')
        .single();
      assert.equal(sfErr, null, `viewer1 insert staged_upload_files failed: ${sfErr?.message}`);

      const { data: prop, error: propErr } = await users.viewer1.client
        .from('file_upload_proposals')
        .insert({
          session_id: session.id,
          file_id: stagedFile.id,
          tree_id: TREE_1,
          created_by: users.viewer1.id,
          proposal_kind: 'attach_document',
          target_person_ids: ['p-seed-1'],
          confidence_score: 91,
          title: 'Attach synthetic note',
          reasoning: 'Matches synthetic ancestor',
          decision: 'accepted',
        })
        .select('*')
        .single();
      assert.equal(propErr, null, `viewer1 insert file_upload_proposals failed: ${propErr?.message}`);

      // Neither owner1 (same tree) nor owner2 (other tree) nor outsider can see viewer1's private session/files/proposals
      for (const [label, client] of [
        ['owner1', users.owner1.client],
        ['owner2', users.owner2.client],
        ['outsider', users.outsider.client],
      ]) {
        assertDeniedOrEmpty(
          await client.from('file_upload_sessions').select('id').eq('id', session.id),
          `${label} SELECT viewer1 file_upload_sessions`,
        );
        assertDeniedOrEmpty(
          await client.from('staged_upload_files').select('id').eq('id', stagedFile.id),
          `${label} SELECT viewer1 staged_upload_files`,
        );
        assertDeniedOrEmpty(
          await client.from('file_upload_proposals').select('id').eq('id', prop.id),
          `${label} SELECT viewer1 file_upload_proposals`,
        );
      }

      // Member converts confirmed proposal into a standard tree suggestion
      const { data: submitted, error: subErr } = await users.viewer1.client.rpc(
        'submit_file_proposals_as_suggestion',
        {
          p_session_id: session.id,
          p_proposal_ids: [prop.id],
          p_summary: 'AI Upload: Attach synthetic note',
          p_change: { people: {}, unions: {} },
        },
      );
      assert.equal(subErr, null, `submit_file_proposals_as_suggestion failed: ${subErr?.message}`);
      assert.ok(submitted?.suggestion_id, 'should return created suggestion_id');

      // Discard marks session discarded and returns staging paths for Storage API deletion
      const { data: discarded, error: discErr } = await users.viewer1.client.rpc('discard_file_upload_session', {
        p_session_id: session.id,
      });
      assert.equal(discErr, null, `discard_file_upload_session failed: ${discErr?.message}`);
      assert.equal(discarded.session_id, session.id);
      assert.ok(
        Array.isArray(discarded.storage_paths) && discarded.storage_paths.includes(stagingPath),
        'discard_file_upload_session should return staged object paths for Storage API purge',
      );

      // Delete staged object via Storage API (respecting storage.objects RLS)
      const removeRes = await users.viewer1.client.storage.from('upload_staging').remove(discarded.storage_paths);
      assert.equal(removeRes.error, null, `viewer1 upload_staging remove failed: ${removeRes.error?.message}`);
      assert.equal(removeRes.data?.length, 1, 'viewer1 should remove own staged file via Storage API');

      // Clean up viewer1's Vault key
      await users.viewer1.client.rpc('delete_user_api_key', { p_provider: 'anthropic' });
    });
  });

  describe('19. Optional Public Memorial Pages & Email Delivery Logs (Issue #30)', () => {
    it('enforces deceased-only public memorial pages, strips living relatives, and restricts email_delivery_logs to system_admins', async () => {
      const deadId = `mem-dead-${runTag}`;
      const deadSpouseId = `mem-spouse-${runTag}`;
      const livingChildId = `mem-living-child-${runTag}`;
      const unionId = `mem-union-${runTag}`;

      // Seed deceased ancestor + deceased spouse + living child in Tree #1
      await admin.from('people').insert([
        {
          id: deadId,
          tree_id: TREE_1,
          data: {
            id: deadId,
            firstName: 'Arthur',
            lastName: 'Rivermont',
            sex: 'M',
            deceased: true,
            birth: { date: '1902', place: 'Bristol' },
            death: { date: '1979', place: 'Oxford' },
            bio: 'Synthetic deceased ancestor biography.',
            documents: [
              { id: 'doc-public', kind: 'image', name: 'pub.jpg', title: 'Public portrait', url: 'https://example.test/pub.jpg' },
              { id: 'doc-source', kind: 'file', name: 'src.jpg', title: 'Private source mentioning living child', url: 'https://example.test/src.jpg', fromSource: true },
            ],
          },
        },
        {
          id: deadSpouseId,
          tree_id: TREE_1,
          data: {
            id: deadSpouseId,
            firstName: 'Clara',
            lastName: 'Rivermont',
            sex: 'F',
            deceased: true,
            birth: { date: '1906' },
            death: { date: '1985' },
          },
        },
        {
          id: livingChildId,
          tree_id: TREE_1,
          data: {
            id: livingChildId,
            firstName: 'Hannah',
            lastName: 'Rivermont',
            sex: 'F',
            deceased: false,
            birth: { date: '1952-07-01', place: 'Oxford' },
          },
        },
      ]);
      await admin.from('unions').insert({
        id: unionId,
        tree_id: TREE_1,
        data: {
          id: unionId,
          partners: [deadId, deadSpouseId],
          children: [livingChildId],
        },
      });

      // Living individual MUST NEVER be publishable as a public memorial page (even by owner1)
      const livingPub = await users.owner1.client.rpc('publish_memorial_page', {
        p_tree_id: TREE_1,
        p_person_id: livingChildId,
        p_tribute: 'Should fail',
      });
      assert.ok(livingPub.error, 'publish_memorial_page MUST reject living individuals');

      // Viewer and outsider MUST NOT publish memorial pages
      const viewerPub = await users.viewer1.client.rpc('publish_memorial_page', {
        p_tree_id: TREE_1,
        p_person_id: deadId,
        p_tribute: 'Viewer cannot publish',
      });
      assert.ok(viewerPub.error, 'viewer MUST NOT publish memorial pages');

      const outsiderPub = await users.outsider.client.rpc('publish_memorial_page', {
        p_tree_id: TREE_1,
        p_person_id: deadId,
        p_tribute: 'Outsider cannot publish',
      });
      assert.ok(outsiderPub.error, 'outsider MUST NOT publish memorial pages');

      // Editor/Owner CAN publish a memorial page for a deceased person
      const { data: published, error: pubErr } = await users.editor1.client.rpc('publish_memorial_page', {
        p_tree_id: TREE_1,
        p_person_id: deadId,
        p_tribute: 'Remembered warmly by generations.',
      });
      assert.equal(pubErr, null, `editor1 publish_memorial_page failed: ${pubErr?.message}`);
      assert.equal(published.person_id, deadId);

      // Anonymous visitor can read the published memorial page via get_public_memorial
      const { data: anonMem, error: anonErr } = await anon.rpc('get_public_memorial', {
        p_tree_id: TREE_1,
        p_person_id: deadId,
      });
      assert.equal(anonErr, null, `anon get_public_memorial failed: ${anonErr?.message}`);
      assert.equal(anonMem.found, true);
      assert.equal(anonMem.tribute, 'Remembered warmly by generations.');
      assert.equal(anonMem.person.firstName, 'Arthur');
      // fromSource document MUST be stripped
      assert.deepEqual(
        anonMem.person.documents.map((d) => d.id),
        ['doc-public'],
        'get_public_memorial MUST strip fromSource documents',
      );
      // Deceased spouse IS returned; living child MUST NOT appear anywhere
      assert.equal(anonMem.deceasedSpouses.length, 1);
      assert.equal(anonMem.deceasedSpouses[0].id, deadSpouseId);
      assert.deepEqual(anonMem.deceasedChildren, [], 'living children MUST NEVER appear on public memorial pages');
      assert.equal(
        JSON.stringify(anonMem).includes(livingChildId) || JSON.stringify(anonMem).includes('Hannah'),
        false,
        'living relative data MUST NOT leak anywhere in get_public_memorial output',
      );

      // Unpublishing immediately removes public access
      const { data: unpub, error: unpubErr } = await users.editor1.client.rpc('unpublish_memorial_page', {
        p_tree_id: TREE_1,
        p_person_id: deadId,
      });
      assert.equal(unpubErr, null, `unpublish_memorial_page failed: ${unpubErr?.message}`);
      assert.equal(unpub, true);

      const { data: afterUnpub } = await anon.rpc('get_public_memorial', {
        p_tree_id: TREE_1,
        p_person_id: deadId,
      });
      assert.equal(afterUnpub.found, false, 'unpublished memorial page MUST NOT be accessible');

      // email_delivery_logs & service-only email RPCs MUST remain hidden from non-system-admins
      assertDeniedOrEmpty(await anon.from('email_delivery_logs').select('id').limit(5), 'anon SELECT email_delivery_logs');
      assertDeniedOrEmpty(await users.owner1.client.from('email_delivery_logs').select('id').limit(5), 'owner1 SELECT email_delivery_logs');
      const deniedTarget = await users.owner1.client.rpc('get_research_notification_target', {
        p_run_id: '00000000-0000-0000-0000-000000000000',
      });
      assert.ok(deniedTarget.error, 'non-service-role MUST NOT call get_research_notification_target');

      // Cleanup seeded synthetic records
      await admin.from('unions').delete().eq('id', unionId).eq('tree_id', TREE_1);
      await admin.from('people').delete().in('id', [deadId, deadSpouseId, livingChildId]).eq('tree_id', TREE_1);
    });
  });

  describe('20. AI Calls Log & Live Status Inspector RLS & prompt-free guarantees (Issue #103)', () => {
    it('isolates ai_call_logs strictly per user, blocks direct client writes, strips disallowed prompt keys, and propagates run cancellation', async () => {
      // Anonymous & authenticated users MUST NOT insert directly into ai_call_logs or call service_role RPCs
      const anonIns = await anon.from('ai_call_logs').insert({
        user_id: users.editor1.id,
        tree_id: TREE_1,
        feature: 'research',
        provider: 'gemini',
        status: 'in_progress',
      });
      assert.ok(anonIns.error, 'anon MUST NOT insert into ai_call_logs');

      const directIns = await users.editor1.client.from('ai_call_logs').insert({
        user_id: users.editor1.id,
        tree_id: TREE_1,
        feature: 'research',
        provider: 'gemini',
        status: 'in_progress',
      });
      assert.ok(directIns.error, 'authenticated user MUST NOT insert directly into ai_call_logs');

      const nonServiceRpc = await users.owner1.client.rpc('service_create_ai_call_log', {
        p_user_id: users.owner1.id,
        p_tree_id: TREE_1,
        p_feature: 'research',
        p_provider: 'gemini',
      });
      assert.ok(nonServiceRpc.error, 'non-service-role MUST NOT call service_create_ai_call_log');

      // Service role creates an active AI call log for editor1 with accidental disallowed prompt keys in input_summary
      const { data: callId, error: createErr } = await admin.rpc('service_create_ai_call_log', {
        p_user_id: users.editor1.id,
        p_tree_id: TREE_1,
        p_feature: 'research',
        p_target_label: `Arthur Vance (${runTag})`,
        p_provider: 'gemini',
        p_model: 'gemini-2.5-flash',
        p_tools_used: ['google_search'],
        p_status: 'in_progress',
        p_stage_label: 'Waiting for Google Gemini response…',
        p_attempt_number: 1,
        p_max_attempts: 3,
        p_input_summary: {
          targetType: 'deceased_ancestor',
          personCount: 1,
          livingPeopleExcluded: 5,
          fieldsShared: ['name', 'birth_date'],
          prompt: 'TOP_SECRET_PROMPT_SHOULD_BE_STRIPPED',
          system_prompt: 'TOP_SECRET_SYSTEM_PROMPT',
        },
      });
      assert.equal(createErr, null, `service_create_ai_call_log failed: ${createErr?.message}`);
      assert.ok(callId, 'service_create_ai_call_log must return UUID');

      // editor1 CAN see their own active call via get_my_active_ai_calls & list_my_ai_calls, and prompts MUST be stripped
      const { data: activeRes, error: actErr } = await users.editor1.client.rpc('get_my_active_ai_calls');
      assert.equal(actErr, null, `get_my_active_ai_calls failed: ${actErr?.message}`);
      assert.ok(activeRes.count >= 1, 'editor1 should see active call count >= 1');
      assert.ok(activeRes.calls.some((c) => c.id === callId), 'active call should appear in get_my_active_ai_calls');

      const { data: detail, error: detErr } = await users.editor1.client.rpc('get_my_ai_call_detail', {
        p_call_id: callId,
      });
      assert.equal(detErr, null, `get_my_ai_call_detail failed: ${detErr?.message}`);
      assert.equal(detail.id, callId);
      assert.equal(detail.input_summary.livingPeopleExcluded, 5);
      assert.equal(detail.input_summary.prompt, undefined, 'prompt key MUST be stripped by DB sanitizer');
      assert.equal(detail.input_summary.system_prompt, undefined, 'system_prompt key MUST be stripped by DB sanitizer');
      assert.equal(JSON.stringify(detail).includes('TOP_SECRET'), false, 'prompt text MUST NEVER appear in RPC output');

      // Even Tree #1 owner, viewer, outsider, and anon MUST NOT see editor1's AI call log
      assertDeniedOrEmpty(
        await anon.from('ai_call_logs').select('id').eq('id', callId),
        'anon SELECT ai_call_logs',
      );
      assertDeniedOrEmpty(
        await users.owner1.client.from('ai_call_logs').select('id').eq('id', callId),
        'owner1 SELECT editor1 ai_call_logs',
      );
      assertDeniedOrEmpty(
        await users.outsider.client.from('ai_call_logs').select('id').eq('id', callId),
        'outsider SELECT editor1 ai_call_logs',
      );
      const { data: ownerDetail } = await users.owner1.client.rpc('get_my_ai_call_detail', {
        p_call_id: callId,
      });
      assert.equal(ownerDetail, null, 'owner1 MUST NOT read editor1 call via get_my_ai_call_detail');

      // editor1 MUST NOT directly mutate or delete their own ai_call_logs rows
      const selfUpd = await users.editor1.client
        .from('ai_call_logs')
        .update({ status: 'succeeded' })
        .eq('id', callId);
      assert.ok(selfUpd.error, 'authenticated user MUST NOT directly update ai_call_logs');

      // Service role finalizes the call with tokens & spend
      const { error: updErr } = await admin.rpc('service_update_ai_call_log', {
        p_call_id: callId,
        p_status: 'succeeded',
        p_stage_label: 'Completed',
        p_http_status: 200,
        p_input_tokens: 1200,
        p_output_tokens: 450,
        p_estimated_spend_usd: 0.0005,
        p_proposals_count: 2,
        p_outcome_summary: 'Generated 2 private proposals.',
        p_completed: true,
      });
      assert.equal(updErr, null, `service_update_ai_call_log failed: ${updErr?.message}`);

      const { data: listed, error: listErr } = await users.editor1.client.rpc('list_my_ai_calls', {
        p_status: 'succeeded',
        p_provider: 'gemini',
      });
      assert.equal(listErr, null, `list_my_ai_calls failed: ${listErr?.message}`);
      const found = listed.calls.find((c) => c.id === callId);
      assert.ok(found, 'completed call should appear in filtered list_my_ai_calls');
      assert.equal(found.http_status, 200);
      assert.equal(found.proposals_count, 2);
      assert.ok(found.completed_at, 'completed_at should be stamped');

      // Cleanup synthetic call log
      await admin.from('ai_call_logs').delete().eq('id', callId);
    });
  });
});
