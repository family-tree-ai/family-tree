-- =====================================================================
-- Synthetic, 100% fictional seed data for LOCAL and DEV environments.
--
-- NEVER run this file against production.
-- Contains ZERO real family names or personal information.
-- Idempotent: safe to re-run via `supabase db reset` or psql on dev.
-- =====================================================================

-- ---------- Trees (Tree #1 public default + Tree #2 private sample) ---

insert into public.trees (id, slug, name, description, visibility, home_person_id) values
  (
    '00000000-0000-0000-0000-000000000001'::uuid,
    'default',
    'Rivermont Family Tree (Synthetic)',
    'Default synthetic family tree for local and dev environments.',
    'public',
    'p-seed-1'
  ),
  (
    '00000000-0000-0000-0000-000000000002'::uuid,
    'oakridge-sample',
    'Oakridge Family Tree (Synthetic)',
    'Secondary private synthetic tree for multi-tree isolation testing.',
    'private',
    'p-t2-1'
  )
on conflict (id) do update
  set name = excluded.name,
      description = excluded.description,
      visibility = excluded.visibility,
      home_person_id = excluded.home_person_id,
      updated_at = now();

-- ---------- People (Tree #1: 3 generations + Tree #2: isolated pair) --

insert into public.people (id, tree_id, data) values
  (
    'p-seed-1',
    '00000000-0000-0000-0000-000000000001'::uuid,
    '{
      "id": "p-seed-1",
      "firstName": "Arthur",
      "lastName": "Rivermont",
      "firstNameHe": "ארתור",
      "lastNameHe": "ריברמונט",
      "sex": "M",
      "deceased": true,
      "birth": { "date": "1924-03-14", "place": "Vienna, Austria" },
      "death": { "date": "2001-11-02", "place": "Haifa, Israel" },
      "burial": { "place": "Haifa, Israel" },
      "bio": "Synthetic sample ancestor: civil engineer who relocated in 1948.",
      "facts": [
        { "label": "Occupation", "value": "Civil Engineer" },
        { "label": "Languages", "value": "German, Hebrew, French" }
      ],
      "documents": [
        {
          "id": "doc-seed-1",
          "url": "https://example.invalid/synthetic/arthur-rivermont-1924-record.png",
          "name": "arthur-rivermont-1924-record.png",
          "kind": "image",
          "title": "Birth registry extract, 1924 (Synthetic)",
          "addedAt": "2026-01-15",
          "fromSource": false
        },
        {
          "id": "doc-seed-2",
          "url": "https://example.invalid/synthetic/arthur-rivermont-source-copy.pdf",
          "name": "arthur-rivermont-source-copy.pdf",
          "kind": "pdf",
          "title": "Archived research page (Synthetic — hidden from guests)",
          "addedAt": "2026-01-16",
          "fromSource": true
        }
      ]
    }'::jsonb
  ),
  (
    'p-seed-2',
    '00000000-0000-0000-0000-000000000001'::uuid,
    '{
      "id": "p-seed-2",
      "firstName": "Clara",
      "lastName": "Ashwood",
      "marriedName": "Rivermont",
      "firstNameHe": "קלרה",
      "lastNameHe": "אשווד",
      "marriedNameHe": "ריברמונט",
      "sex": "F",
      "deceased": true,
      "birth": { "date": "1927-07-22", "place": "Lyon, France" },
      "death": { "date": "2008-05-19", "place": "Haifa, Israel" },
      "bio": "Synthetic sample ancestor: botanist and music teacher."
    }'::jsonb
  ),
  (
    'p-seed-3',
    '00000000-0000-0000-0000-000000000001'::uuid,
    '{
      "id": "p-seed-3",
      "firstName": "Daniel",
      "lastName": "Rivermont",
      "firstNameHe": "דניאל",
      "lastNameHe": "ריברמונט",
      "sex": "M",
      "deceased": false,
      "birth": { "date": "1954-09-08", "place": "Tel Aviv, Israel" }
    }'::jsonb
  ),
  (
    'p-seed-4',
    '00000000-0000-0000-0000-000000000001'::uuid,
    '{
      "id": "p-seed-4",
      "firstName": "Miriam",
      "lastName": "Clearwater",
      "marriedName": "Rivermont",
      "firstNameHe": "מרים",
      "lastNameHe": "קלירווטר",
      "marriedNameHe": "ריברמונט",
      "sex": "F",
      "deceased": false,
      "birth": { "date": "1956-12-03", "place": "Paris, France" }
    }'::jsonb
  ),
  (
    'p-seed-5',
    '00000000-0000-0000-0000-000000000001'::uuid,
    '{
      "id": "p-seed-5",
      "firstName": "Hannah",
      "lastName": "Rivermont",
      "firstNameHe": "חנה",
      "lastNameHe": "ריברמונט",
      "sex": "F",
      "deceased": true,
      "birth": { "date": "1958-04-17", "place": "Tel Aviv, Israel" },
      "death": { "date": "2020-02-11", "place": "Jerusalem, Israel" },
      "bio": "Synthetic sample relative: archivist and historian."
    }'::jsonb
  ),
  (
    'p-seed-6',
    '00000000-0000-0000-0000-000000000001'::uuid,
    '{
      "id": "p-seed-6",
      "firstName": "Ethan",
      "lastName": "Rivermont",
      "firstNameHe": "איתן",
      "lastNameHe": "ריברמונט",
      "sex": "M",
      "deceased": false,
      "birth": { "date": "1986-06-21", "place": "Tel Aviv, Israel" }
    }'::jsonb
  ),
  (
    'p-seed-7',
    '00000000-0000-0000-0000-000000000001'::uuid,
    '{
      "id": "p-seed-7",
      "firstName": "Maya",
      "lastName": "Rivermont",
      "firstNameHe": "מאיה",
      "lastNameHe": "ריברמונט",
      "sex": "F",
      "deceased": false,
      "birth": { "date": "1989-10-12", "place": "Tel Aviv, Israel" }
    }'::jsonb
  ),
  (
    'p-t2-1',
    '00000000-0000-0000-0000-000000000002'::uuid,
    '{
      "id": "p-t2-1",
      "firstName": "Julian",
      "lastName": "Oakridge",
      "sex": "M",
      "deceased": true,
      "birth": { "date": "1930-05-09", "place": "Prague, Czechia" },
      "death": { "date": "2012-08-14", "place": "Boston, USA" }
    }'::jsonb
  ),
  (
    'p-t2-2',
    '00000000-0000-0000-0000-000000000002'::uuid,
    '{
      "id": "p-t2-2",
      "firstName": "Nadia",
      "lastName": "Oakridge",
      "sex": "F",
      "deceased": false,
      "birth": { "date": "1962-11-28", "place": "Boston, USA" }
    }'::jsonb
  )
on conflict (id) do update
  set tree_id = excluded.tree_id,
      data = excluded.data,
      updated_at = now();

-- ---------- Unions ----------------------------------------------------

insert into public.unions (id, tree_id, data) values
  (
    'u-seed-1',
    '00000000-0000-0000-0000-000000000001'::uuid,
    '{
      "id": "u-seed-1",
      "partners": ["p-seed-1", "p-seed-2"],
      "children": ["p-seed-3", "p-seed-5"],
      "kind": "married",
      "marriage": { "date": "1951-06-10", "place": "Haifa, Israel" }
    }'::jsonb
  ),
  (
    'u-seed-2',
    '00000000-0000-0000-0000-000000000001'::uuid,
    '{
      "id": "u-seed-2",
      "partners": ["p-seed-3", "p-seed-4"],
      "children": ["p-seed-6", "p-seed-7"],
      "kind": "married",
      "marriage": { "date": "1982-08-18", "place": "Tel Aviv, Israel" }
    }'::jsonb
  ),
  (
    'u-t2-1',
    '00000000-0000-0000-0000-000000000002'::uuid,
    '{
      "id": "u-t2-1",
      "partners": ["p-t2-1"],
      "children": ["p-t2-2"],
      "kind": "married"
    }'::jsonb
  )
on conflict (id) do update
  set tree_id = excluded.tree_id,
      data = excluded.data,
      updated_at = now();

-- ---------- Sample Research Findings ----------------------------------

insert into public.findings (id, tree_id, data) values
  (
    'f-seed-1',
    '00000000-0000-0000-0000-000000000001'::uuid,
    '{
      "id": "f-seed-1",
      "personId": "p-seed-1",
      "personName": "Arthur Rivermont",
      "type": "field",
      "field": "burial.date",
      "value": "2001-11-04",
      "confidence": "high",
      "sourceTitle": "Synthetic Municipal Registry Archive",
      "sourceUrl": "https://example.invalid/synthetic/registry-2001",
      "sourceQuote": "Rivermont, Arthur — interred 4 November 2001, Haifa.",
      "foundBy": "research",
      "foundAt": "2026-02-01"
    }'::jsonb
  ),
  (
    'f-seed-2',
    '00000000-0000-0000-0000-000000000001'::uuid,
    '{
      "id": "f-seed-2",
      "personId": "p-seed-2",
      "personName": "Clara Ashwood",
      "type": "field",
      "field": "fact",
      "value": { "label": "Education", "value": "Conservatoire de Lyon" },
      "confidence": "medium",
      "sourceTitle": "Synthetic Alumni Yearbook 1947",
      "sourceQuote": "Ashwood, Clara — Piano & Botany honors, class of 1947.",
      "foundBy": "research",
      "foundAt": "2026-02-02"
    }'::jsonb
  )
on conflict (id) do update
  set tree_id = excluded.tree_id,
      data = excluded.data;

-- ---------- Sample Suggestion (inserted only when a dev user exists) --

insert into public.suggestions (id, tree_id, created_by, summary, change, status)
select
  '00000000-0000-4000-8000-000000000001'::uuid,
  '00000000-0000-0000-0000-000000000001'::uuid,
  u.id,
  'Add synthetic middle name for Clara Ashwood',
  '{"type": "updatePerson", "personId": "p-seed-2", "patch": {"middleName": "Louise"}}'::jsonb,
  'pending'
from auth.users u
order by u.created_at asc
limit 1
on conflict (id) do nothing;
