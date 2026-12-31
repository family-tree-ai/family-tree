import type { FamilyData, LifeEvent, Person, PersonDoc, Sex } from '../types';
import { FamilyGraph } from './graph';

export interface PublicMemorialRelative {
  id: string;
  firstName: string;
  lastName: string;
  firstNameHe?: string;
  lastNameHe?: string;
  nativeLang?: string;
  sex: Sex;
  birthYear?: string;
  deathYear?: string;
  hasMemorial: boolean;
}

export interface PublicMemorialPerson {
  id: string;
  firstName: string;
  lastName: string;
  firstNameHe?: string;
  lastNameHe?: string;
  middleName?: string;
  middleNameHe?: string;
  nickname?: string;
  nicknameHe?: string;
  marriedName?: string;
  marriedNameHe?: string;
  nativeLang?: string;
  sex: Sex;
  deceased: true;
  photo?: string;
  birth?: LifeEvent;
  death?: LifeEvent & { cause?: string };
  burial?: LifeEvent;
  bio?: string;
  facts?: { label: string; value: string }[];
  documents?: PersonDoc[];
}

export interface PublicMemorialData {
  found: boolean;
  treeId?: string;
  treeName?: string;
  personId?: string;
  tribute?: string | null;
  publishedAt?: string;
  person?: PublicMemorialPerson;
  deceasedParents?: PublicMemorialRelative[];
  deceasedSpouses?: PublicMemorialRelative[];
  deceasedChildren?: PublicMemorialRelative[];
}

export interface TreeMemorialRecord {
  tree_id: string;
  person_id: string;
  tribute: string | null;
  published_at: string;
  updated_at?: string;
}

const YEAR_RE = /\b(1[0-9]{3}|20[0-2][0-9])\b/;

function extractYear(dateStr?: string): string | undefined {
  if (!dateStr) return undefined;
  return dateStr.match(YEAR_RE)?.[1];
}

/** Parse `#memorial/<treeId>/<personId>` from `location.hash`. */
export function parseMemorialHash(hash: string): { treeId: string; personId: string } | null {
  const clean = hash.replace(/^#/, '').trim();
  const match = clean.match(/^memorial\/([^/?#]+)\/([^/?#]+)$/i);
  if (!match) return null;
  try {
    const treeId = decodeURIComponent(match[1]).trim();
    const personId = decodeURIComponent(match[2]).trim();
    if (!treeId || !personId) return null;
    return { treeId, personId };
  } catch {
    return null;
  }
}

export function buildMemorialHash(treeId: string, personId: string): string {
  return `#memorial/${encodeURIComponent(treeId)}/${encodeURIComponent(personId)}`;
}

export function buildMemorialUrl(treeId: string, personId: string, baseHref?: string): string {
  const base = (baseHref ?? (typeof location !== 'undefined' ? location.origin + location.pathname : '')).replace(/#.*$/, '');
  return `${base}${buildMemorialHash(treeId, personId)}`;
}

function toDeceasedRelative(p: Person, publishedIds: Set<string>): PublicMemorialRelative | null {
  if (!p.deceased) return null;
  return {
    id: p.id,
    firstName: p.firstName,
    lastName: p.lastName,
    firstNameHe: p.firstNameHe,
    lastNameHe: p.lastNameHe,
    nativeLang: p.nativeLang,
    sex: p.sex,
    birthYear: extractYear(p.birth?.date),
    deathYear: extractYear(p.death?.date),
    hasMemorial: publishedIds.has(p.id),
  };
}

/**
 * Local-mode / unit-test counterpart to Postgres `get_public_memorial(...)`.
 * Enforces identical strict privacy rules:
 * - Refuses living individuals (`found: false`).
 * - Strips `fromSource: true` documents.
 * - Excludes all living parents, spouses, and children (zero living-relative exposure).
 */
export function buildLocalMemorial(
  data: FamilyData,
  personId: string,
  options?: { treeId?: string; treeName?: string; tribute?: string | null; publishedAt?: string; publishedIds?: Set<string> },
): PublicMemorialData {
  const person = data.people[personId];
  if (!person || !person.deceased) {
    return { found: false };
  }
  const publishedIds = options?.publishedIds ?? new Set<string>([personId]);
  const graph = new FamilyGraph(data);

  const deceasedParents = graph
    .parents(personId)
    .map((p) => toDeceasedRelative(p, publishedIds))
    .filter((x): x is PublicMemorialRelative => x !== null);

  const seenSpouses = new Set<string>();
  const deceasedSpouses: PublicMemorialRelative[] = [];
  for (const u of graph.unionsOf(personId)) {
    for (const pid of u.partners) {
      if (pid === personId || seenSpouses.has(pid)) continue;
      seenSpouses.add(pid);
      const rel = graph.get(pid);
      if (rel) {
        const summary = toDeceasedRelative(rel, publishedIds);
        if (summary) deceasedSpouses.push(summary);
      }
    }
  }

  const deceasedChildren = graph
    .children(personId)
    .map((p) => toDeceasedRelative(p, publishedIds))
    .filter((x): x is PublicMemorialRelative => x !== null);

  return {
    found: true,
    treeId: options?.treeId ?? 'local',
    treeName: options?.treeName ?? 'My Family Tree',
    personId: person.id,
    tribute: options?.tribute ?? null,
    publishedAt: options?.publishedAt ?? new Date().toISOString(),
    person: {
      id: person.id,
      firstName: person.firstName,
      lastName: person.lastName,
      firstNameHe: person.firstNameHe,
      lastNameHe: person.lastNameHe,
      middleName: person.middleName,
      middleNameHe: person.middleNameHe,
      nickname: person.nickname,
      nicknameHe: person.nicknameHe,
      marriedName: person.marriedName,
      marriedNameHe: person.marriedNameHe,
      nativeLang: person.nativeLang,
      sex: person.sex,
      deceased: true,
      photo: person.photo,
      birth: person.birth,
      death: person.death,
      burial: person.burial,
      bio: person.bio,
      facts: person.facts ?? [],
      documents: (person.documents ?? []).filter((d) => !d.fromSource),
    },
    deceasedParents,
    deceasedSpouses,
    deceasedChildren,
  };
}

const LOCAL_MEMORIALS_STORAGE_KEY = 'ft:local-memorials';

export function loadLocalMemorials(): Record<string, TreeMemorialRecord> {
  try {
    const raw = localStorage.getItem(LOCAL_MEMORIALS_STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, TreeMemorialRecord>;
  } catch {
    return {};
  }
}

export function saveLocalMemorial(personId: string, tribute?: string | null): TreeMemorialRecord {
  const map = loadLocalMemorials();
  const now = new Date().toISOString();
  const rec: TreeMemorialRecord = {
    tree_id: 'local',
    person_id: personId,
    tribute: tribute?.trim() || null,
    published_at: map[personId]?.published_at ?? now,
    updated_at: now,
  };
  map[personId] = rec;
  try {
    localStorage.setItem(LOCAL_MEMORIALS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors in private browsing
  }
  return rec;
}

export function removeLocalMemorial(personId: string): void {
  const map = loadLocalMemorials();
  delete map[personId];
  try {
    localStorage.setItem(LOCAL_MEMORIALS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}
