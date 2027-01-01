#!/usr/bin/env node
/**
 * Reset the develop Supabase environment (DB tables, Auth users/identities,
 * and `photos` Storage bucket) and restore all data from production.
 *
 * Security & privacy guarantees:
 * - Reads production strictly in READ ONLY transactions.
 * - Streams SQL over stdin to `psql` (no data dumps written to disk).
 * - Never prints personal names, emails, URLs, or secrets to stdout/stderr.
 * - Rewrites all production Supabase URLs to the develop project ref.
 */

import { spawnSync } from 'node:child_process';

function requireEnv(name) {
  const val = process.env[name]?.trim();
  if (!val) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return val;
}

const PROD = {
  label: 'production',
  ref: requireEnv('PROD_SUPABASE_PROJECT_REF'),
  password: requireEnv('PROD_SUPABASE_DB_PASSWORD'),
  region: requireEnv('PROD_SUPABASE_REGION'),
  serviceKey: requireEnv('PROD_SUPABASE_SERVICE_ROLE_KEY'),
};

const DEV = {
  label: 'develop',
  ref: requireEnv('DEV_SUPABASE_PROJECT_REF'),
  password: requireEnv('DEV_SUPABASE_DB_PASSWORD'),
  region: requireEnv('DEV_SUPABASE_REGION'),
  serviceKey: requireEnv('DEV_SUPABASE_SERVICE_ROLE_KEY'),
};

if (PROD.ref === DEV.ref) {
  throw new Error('Safety abort: PROD_SUPABASE_PROJECT_REF and DEV_SUPABASE_PROJECT_REF must be different.');
}

const POOLER_SHARDS = ['aws-0', 'aws-1', 'aws-2'];

function runPsql(conn, sql, { readOnly = false, tuplesOnly = false } = {}) {
  const args = [
    '-h', conn.host,
    '-p', '5432',
    '-U', `postgres.${conn.ref}`,
    '-d', 'postgres',
    '-v', 'ON_ERROR_STOP=1',
    '-X',
  ];
  if (tuplesOnly) {
    args.push('-t', '-A');
  }

  const env = {
    ...process.env,
    PGPASSWORD: conn.password,
    PGSSLMODE: 'require',
  };
  if (readOnly) {
    env.PGOPTIONS = '-c default_transaction_read_only=on';
  }

  const res = spawnSync('psql', args, {
    input: sql,
    encoding: 'utf8',
    env,
    maxBuffer: 256 * 1024 * 1024,
  });

  if (res.error) {
    throw new Error(`Failed to invoke psql: ${res.error.message}`);
  }
  if (res.status !== 0) {
    const stderr = (res.stderr || '').trim().slice(0, 400);
    throw new Error(`psql exited with code ${res.status} on ${conn.label}: ${stderr}`);
  }
  return res.stdout;
}

function resolvePoolerHost(target) {
  for (const shard of POOLER_SHARDS) {
    const host = `${shard}-${target.region}.pooler.supabase.com`;
    const res = spawnSync(
      'psql',
      ['-h', host, '-p', '5432', '-U', `postgres.${target.ref}`, '-d', 'postgres', '-t', '-A', '-X', '-c', 'select 1;'],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          PGPASSWORD: target.password,
          PGSSLMODE: 'require',
          PGOPTIONS: '-c default_transaction_read_only=on',
        },
      },
    );
    if (res.status === 0) {
      console.log(`Connected to ${target.label} via ${shard}-${target.region}.pooler.supabase.com`);
      return { ...target, host };
    }
    const err = res.stderr || '';
    if (/tenant.+not found/i.test(err)) {
      continue;
    }
    throw new Error(`Could not connect to ${target.label} via ${host}: ${err.trim().slice(0, 300)}`);
  }
  throw new Error(`Could not locate Supabase Session Pooler shard for ${target.label} (${target.region}).`);
}

function queryJson(conn, innerSql, { readOnly = true } = {}) {
  const sql = `select coalesce(json_agg(t), '[]'::json)::text from (${innerSql}) t;`;
  const out = runPsql(conn, sql, { readOnly, tuplesOnly: true }).trim();
  return out ? JSON.parse(out) : [];
}

function sqlLit(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') return String(v);
  return `'${String(v).replace(/'/g, "''")}'`;
}

function sqlJsonb(v, rewriteUrls = false) {
  if (v === null || v === undefined) return 'NULL';
  let s = typeof v === 'string' ? v : JSON.stringify(v);
  if (rewriteUrls) {
    s = s.replaceAll(`${PROD.ref}.supabase.co`, `${DEV.ref}.supabase.co`);
  }
  return `'${s.replace(/'/g, "''")}'::jsonb`;
}

function rewriteStr(v) {
  if (v === null || v === undefined) return null;
  return String(v).replaceAll(`${PROD.ref}.supabase.co`, `${DEV.ref}.supabase.co`);
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function syncStorage(prodConn, devConn) {
  console.log('Step 1/4: Resetting and syncing `photos` Storage bucket...');

  const devObjects = queryJson(
    devConn,
    `select name from storage.objects where bucket_id = 'photos' order by name`,
    { readOnly: true },
  );

  if (devObjects.length > 0) {
    let deleted = 0;
    for (const batch of chunk(devObjects.map((o) => o.name), 100)) {
      const delRes = await fetch(`https://${DEV.ref}.supabase.co/storage/v1/object/photos`, {
        method: 'DELETE',
        headers: {
          apikey: DEV.serviceKey,
          Authorization: `Bearer ${DEV.serviceKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ prefixes: batch }),
      });
      if (!delRes.ok) {
        const text = await delRes.text();
        throw new Error(`Failed to clear dev storage batch (HTTP ${delRes.status}): ${text.slice(0, 200)}`);
      }
      deleted += batch.length;
    }
    console.log(`Cleared ${deleted} existing object(s) from develop photos bucket.`);
  } else {
    console.log('Develop photos bucket is already empty.');
  }

  const prodObjects = queryJson(
    prodConn,
    `select name, coalesce(metadata->>'mimetype', 'application/octet-stream') as mimetype from storage.objects where bucket_id = 'photos' order by name`,
    { readOnly: true },
  );

  let copied = 0;
  const concurrency = 5;

  async function copyObject(obj) {
    const encodedPath = obj.name.split('/').map(encodeURIComponent).join('/');
    const dlRes = await fetch(
      `https://${PROD.ref}.supabase.co/storage/v1/object/authenticated/photos/${encodedPath}`,
      {
        headers: {
          apikey: PROD.serviceKey,
          Authorization: `Bearer ${PROD.serviceKey}`,
        },
      },
    );
    if (!dlRes.ok) {
      throw new Error(`Failed downloading production storage object #${copied + 1} (HTTP ${dlRes.status})`);
    }
    const buf = Buffer.from(await dlRes.arrayBuffer());

    const upRes = await fetch(
      `https://${DEV.ref}.supabase.co/storage/v1/object/photos/${encodedPath}`,
      {
        method: 'POST',
        headers: {
          apikey: DEV.serviceKey,
          Authorization: `Bearer ${DEV.serviceKey}`,
          'Content-Type': obj.mimetype || 'application/octet-stream',
          'x-upsert': 'true',
        },
        body: buf,
      },
    );
    if (!upRes.ok) {
      const txt = await upRes.text();
      throw new Error(`Failed uploading develop storage object #${copied + 1} (HTTP ${upRes.status}): ${txt.slice(0, 160)}`);
    }
    copied++;
  }

  for (const batch of chunk(prodObjects, concurrency)) {
    await Promise.all(batch.map(copyObject));
  }

  console.log(`Copied ${copied}/${prodObjects.length} storage object(s) from production to develop.`);
  return prodObjects.length;
}

function readProductionData(prodConn) {
  console.log('Step 2/4: Reading production database tables (read-only)...');

  const data = {
    users: queryJson(
      prodConn,
      `select id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
              raw_app_meta_data, raw_user_meta_data, is_super_admin, created_at, updated_at,
              is_sso_user, is_anonymous
         from auth.users
        order by created_at`,
    ),
    identities: queryJson(
      prodConn,
      `select id, provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at
         from auth.identities
        order by created_at`,
    ),
    people: queryJson(prodConn, `select id, data, updated_at, updated_by from public.people order by id`),
    unions: queryJson(prodConn, `select id, data, updated_at, updated_by from public.unions order by id`),
    profiles: queryJson(
      prodConn,
      `select user_id, email, display_name, avatar_url, role, person_id, claim, attempts, registered_at, created_at
         from public.profiles
        order by created_at`,
    ),
    pending_users: queryJson(
      prodConn,
      `select email, role, person_id, invited_by, created_at from public.pending_users order by email`,
    ),
    suggestions: queryJson(
      prodConn,
      `select id, created_by, created_at, summary, change, status, decided_by, decided_at
         from public.suggestions
        order by created_at`,
    ),
    findings: queryJson(
      prodConn,
      `select id, data, added_by, added_at from public.findings order by id`,
    ),
    finding_decisions: queryJson(
      prodConn,
      `select finding_id, record, decided_by, decided_at from public.finding_decisions order by finding_id`,
    ),
  };

  console.log(
    'Production counts:',
    JSON.stringify({
      auth_users: data.users.length,
      auth_identities: data.identities.length,
      people: data.people.length,
      unions: data.unions.length,
      profiles: data.profiles.length,
      pending_users: data.pending_users.length,
      suggestions: data.suggestions.length,
      findings: data.findings.length,
      finding_decisions: data.finding_decisions.length,
    }),
  );

  return data;
}

function restoreIntoDevelop(devConn, data) {
  console.log('Step 3/4: Dropping develop DB/Auth rows and restoring production data in a single transaction...');

  const lines = [
    'BEGIN;',
    'DELETE FROM public.finding_decisions;',
    'DELETE FROM public.findings;',
    'DELETE FROM public.suggestions;',
    'DELETE FROM public.pending_users;',
    'DELETE FROM public.profiles;',
    'DELETE FROM public.unions;',
    'DELETE FROM public.people;',
    'DELETE FROM auth.identities;',
    'DELETE FROM auth.sessions;',
    'DELETE FROM auth.refresh_tokens;',
    'DELETE FROM auth.users;',
  ];

  for (const u of data.users) {
    lines.push(
      `INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, is_super_admin, created_at, updated_at, is_sso_user, is_anonymous) VALUES (${sqlLit(u.id)}::uuid, ${sqlLit(u.instance_id)}::uuid, ${sqlLit(u.aud)}, ${sqlLit(u.role)}, ${sqlLit(u.email)}, ${sqlLit(u.encrypted_password)}, ${sqlLit(u.email_confirmed_at)}::timestamptz, ${sqlJsonb(u.raw_app_meta_data)}, ${sqlJsonb(u.raw_user_meta_data)}, ${sqlLit(u.is_super_admin)}, ${sqlLit(u.created_at)}::timestamptz, ${sqlLit(u.updated_at)}::timestamptz, ${sqlLit(u.is_sso_user)}, ${sqlLit(u.is_anonymous)});`,
    );
  }

  for (const ident of data.identities) {
    lines.push(
      `INSERT INTO auth.identities (id, provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at) VALUES (${sqlLit(ident.id)}::uuid, ${sqlLit(ident.provider_id)}, ${sqlLit(ident.user_id)}::uuid, ${sqlJsonb(ident.identity_data)}, ${sqlLit(ident.provider)}, ${sqlLit(ident.last_sign_in_at)}::timestamptz, ${sqlLit(ident.created_at)}::timestamptz, ${sqlLit(ident.updated_at)}::timestamptz);`,
    );
  }

  for (const batch of chunk(data.people, 100)) {
    const vals = batch
      .map((r) => `(${sqlLit(r.id)}, ${sqlJsonb(r.data, true)}, ${sqlLit(r.updated_at)}::timestamptz, ${sqlLit(r.updated_by)}::uuid)`)
      .join(',\n');
    lines.push(`INSERT INTO public.people (id, data, updated_at, updated_by) VALUES\n${vals};`);
  }

  for (const batch of chunk(data.unions, 100)) {
    const vals = batch
      .map((r) => `(${sqlLit(r.id)}, ${sqlJsonb(r.data, false)}, ${sqlLit(r.updated_at)}::timestamptz, ${sqlLit(r.updated_by)}::uuid)`)
      .join(',\n');
    lines.push(`INSERT INTO public.unions (id, data, updated_at, updated_by) VALUES\n${vals};`);
  }

  for (const p of data.profiles) {
    lines.push(
      `INSERT INTO public.profiles (user_id, email, display_name, avatar_url, role, person_id, claim, attempts, registered_at, created_at) VALUES (${sqlLit(p.user_id)}::uuid, ${sqlLit(p.email)}, ${sqlLit(p.display_name)}, ${sqlLit(rewriteStr(p.avatar_url))}, ${sqlLit(p.role)}, ${sqlLit(p.person_id)}, ${sqlJsonb(p.claim)}, ${sqlLit(p.attempts)}, ${sqlLit(p.registered_at)}::timestamptz, ${sqlLit(p.created_at)}::timestamptz) ON CONFLICT (user_id) DO UPDATE SET email = EXCLUDED.email, display_name = EXCLUDED.display_name, avatar_url = EXCLUDED.avatar_url, role = EXCLUDED.role, person_id = EXCLUDED.person_id, claim = EXCLUDED.claim, attempts = EXCLUDED.attempts, registered_at = EXCLUDED.registered_at, created_at = EXCLUDED.created_at;`,
    );
  }

  for (const pu of data.pending_users) {
    lines.push(
      `INSERT INTO public.pending_users (email, role, person_id, invited_by, created_at) VALUES (${sqlLit(pu.email)}, ${sqlLit(pu.role)}, ${sqlLit(pu.person_id)}, ${sqlLit(pu.invited_by)}::uuid, ${sqlLit(pu.created_at)}::timestamptz);`,
    );
  }

  for (const s of data.suggestions) {
    lines.push(
      `INSERT INTO public.suggestions (id, created_by, created_at, summary, change, status, decided_by, decided_at) VALUES (${sqlLit(s.id)}::uuid, ${sqlLit(s.created_by)}::uuid, ${sqlLit(s.created_at)}::timestamptz, ${sqlLit(s.summary)}, ${sqlJsonb(s.change, true)}, ${sqlLit(s.status)}, ${sqlLit(s.decided_by)}::uuid, ${sqlLit(s.decided_at)}::timestamptz);`,
    );
  }

  for (const batch of chunk(data.findings, 100)) {
    const vals = batch
      .map((r) => `(${sqlLit(r.id)}, ${sqlJsonb(r.data, true)}, ${sqlLit(r.added_by)}::uuid, ${sqlLit(r.added_at)}::timestamptz)`)
      .join(',\n');
    lines.push(`INSERT INTO public.findings (id, data, added_by, added_at) VALUES\n${vals};`);
  }

  for (const batch of chunk(data.finding_decisions, 100)) {
    const vals = batch
      .map((r) => `(${sqlLit(r.finding_id)}, ${sqlJsonb(r.record, true)}, ${sqlLit(r.decided_by)}::uuid, ${sqlLit(r.decided_at)}::timestamptz)`)
      .join(',\n');
    lines.push(`INSERT INTO public.finding_decisions (finding_id, record, decided_by, decided_at) VALUES\n${vals};`);
  }

  lines.push('COMMIT;');
  runPsql(devConn, lines.join('\n'), { readOnly: false });
}

function verifyDevelop(devConn, expected, expectedStorage) {
  console.log('Step 4/4: Verifying develop row counts, storage objects, and URL rewrites...');

  const [stats] = queryJson(
    devConn,
    `select
      (select count(*)::int from auth.users) as auth_users,
      (select count(*)::int from auth.identities) as auth_identities,
      (select count(*)::int from public.people) as people,
      (select count(*)::int from public.unions) as unions,
      (select count(*)::int from public.profiles) as profiles,
      (select count(*)::int from public.pending_users) as pending_users,
      (select count(*)::int from public.suggestions) as suggestions,
      (select count(*)::int from public.findings) as findings,
      (select count(*)::int from public.finding_decisions) as finding_decisions,
      (select count(*)::int from storage.objects where bucket_id = 'photos') as storage_photos,
      (select count(*)::int from public.people where data::text like '%${PROD.ref}%') as prod_urls_people,
      (select count(*)::int from public.findings where data::text like '%${PROD.ref}%') as prod_urls_findings,
      (select count(*)::int from public.finding_decisions where record::text like '%${PROD.ref}%') as prod_urls_decisions,
      (select count(*)::int from public.suggestions where change::text like '%${PROD.ref}%') as prod_urls_suggestions`,
    { readOnly: true },
  );

  console.log('Develop verification counts:', JSON.stringify(stats));

  const checks = [
    ['auth_users', stats.auth_users, expected.users.length],
    ['auth_identities', stats.auth_identities, expected.identities.length],
    ['people', stats.people, expected.people.length],
    ['unions', stats.unions, expected.unions.length],
    ['profiles', stats.profiles, expected.profiles.length],
    ['pending_users', stats.pending_users, expected.pending_users.length],
    ['suggestions', stats.suggestions, expected.suggestions.length],
    ['findings', stats.findings, expected.findings.length],
    ['finding_decisions', stats.finding_decisions, expected.finding_decisions.length],
    ['storage_photos', stats.storage_photos, expectedStorage],
    ['prod_urls_people', stats.prod_urls_people, 0],
    ['prod_urls_findings', stats.prod_urls_findings, 0],
    ['prod_urls_decisions', stats.prod_urls_decisions, 0],
    ['prod_urls_suggestions', stats.prod_urls_suggestions, 0],
  ];

  const failures = checks.filter(([, actual, exp]) => actual !== exp);
  if (failures.length > 0) {
    throw new Error(
      `Verification mismatch: ${failures.map(([k, a, e]) => `${k} (got ${a}, expected ${e})`).join(', ')}`,
    );
  }
  console.log('Verification passed: develop matches production with zero production URLs remaining.');
}

async function main() {
  const prodConn = resolvePoolerHost(PROD);
  const devConn = resolvePoolerHost(DEV);

  const storageCount = await syncStorage(prodConn, devConn);
  const prodData = readProductionData(prodConn);
  restoreIntoDevelop(devConn, prodData);
  verifyDevelop(devConn, prodData, storageCount);
}

main().catch((err) => {
  console.error(`Sync failed: ${err.message}`);
  process.exit(1);
});
