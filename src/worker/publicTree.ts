/**
 * Public-only tree fetching and strict privacy sanitization for Cloudflare Worker
 * search/AI bot endpoints (#6).
 *
 * Privacy guardrails:
 * 1. Fetches data exclusively via Supabase's `guest_tree()` RPC using the public
 *    publishable/anon key (NEVER `service_role`, NEVER direct table queries).
 * 2. Applies defense-in-depth sanitization so ONLY deceased individuals
 *    (`deceased === true`), whitelisted public fields, non-`fromSource`
 *    documents, and deceased-only family links can ever reach bot outputs.
 */

export interface PublicLifeEvent {
  date?: string;
  qualifier?: 'about' | 'before' | 'after';
  place?: string;
}

export interface PublicDeathEvent extends PublicLifeEvent {
  cause?: string;
}

export interface PublicDoc {
  id: string;
  name: string;
  kind: 'image' | 'pdf' | 'file';
  url: string;
  title?: string;
  sourceUrl?: string;
  addedAt?: string;
}

export interface PublicFact {
  label: string;
  value: string;
}

export interface PublicPerson {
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
  sex: 'M' | 'F' | 'U';
  deceased: true;
  birth?: PublicLifeEvent;
  death?: PublicDeathEvent;
  burial?: PublicLifeEvent;
  photo?: string;
  bio?: string;
  facts?: PublicFact[];
  documents?: PublicDoc[];
}

export interface PublicRelatives {
  parents: PublicPerson[];
  spouses: PublicPerson[];
  children: PublicPerson[];
}

export interface PublicTree {
  deceased: Map<string, PublicPerson>;
  deceasedList: PublicPerson[];
  relatives: Map<string, PublicRelatives>;
  homePersonId: string | null;
}

const VALID_QUALIFIERS = new Set(['about', 'before', 'after']);
const VALID_DOC_KINDS = new Set(['image', 'pdf', 'file']);
const UPSTREAM_TIMEOUT_MS = 8000;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asSafeHttpUrl(value: unknown): string | undefined {
  const str = asNonEmptyString(value);
  if (!str) return undefined;
  try {
    const parsed = new URL(str);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function sanitizeLifeEvent(value: unknown): PublicLifeEvent | undefined {
  const rec = asRecord(value);
  if (!rec) return undefined;
  const date = asNonEmptyString(rec.date);
  const place = asNonEmptyString(rec.place);
  const rawQualifier = asNonEmptyString(rec.qualifier);
  const qualifier =
    rawQualifier && VALID_QUALIFIERS.has(rawQualifier)
      ? (rawQualifier as 'about' | 'before' | 'after')
      : undefined;

  if (!date && !place) return undefined;
  const event: PublicLifeEvent = {};
  if (date) event.date = date;
  if (qualifier) event.qualifier = qualifier;
  if (place) event.place = place;
  return event;
}

function sanitizeDeathEvent(value: unknown): PublicDeathEvent | undefined {
  const base = sanitizeLifeEvent(value);
  const rec = asRecord(value);
  const cause = rec ? asNonEmptyString(rec.cause) : undefined;
  if (!base && !cause) return undefined;
  return {
    ...(base ?? {}),
    ...(cause ? { cause } : {}),
  };
}

function sanitizeDocuments(value: unknown): PublicDoc[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const docs: PublicDoc[] = [];
  for (const item of value) {
    const rec = asRecord(item);
    if (!rec) continue;
    // Never expose saved research source copies (they may mention living relatives).
    if (rec.fromSource === true) continue;
    const id = asNonEmptyString(rec.id);
    const name = asNonEmptyString(rec.name);
    const url = asSafeHttpUrl(rec.url);
    if (!id || !name || !url) continue;
    const rawKind = asNonEmptyString(rec.kind);
    const kind =
      rawKind && VALID_DOC_KINDS.has(rawKind)
        ? (rawKind as 'image' | 'pdf' | 'file')
        : 'file';
    const doc: PublicDoc = { id, name, kind, url };
    const title = asNonEmptyString(rec.title);
    const sourceUrl = asSafeHttpUrl(rec.sourceUrl);
    const addedAt = asNonEmptyString(rec.addedAt);
    if (title) doc.title = title;
    if (sourceUrl) doc.sourceUrl = sourceUrl;
    if (addedAt) doc.addedAt = addedAt;
    docs.push(doc);
  }
  return docs.length > 0 ? docs : undefined;
}

function sanitizeFacts(value: unknown): PublicFact[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const facts: PublicFact[] = [];
  for (const item of value) {
    const rec = asRecord(item);
    if (!rec) continue;
    const label = asNonEmptyString(rec.label);
    const val = asNonEmptyString(rec.value);
    if (label && val) {
      facts.push({ label, value: val });
    }
  }
  return facts.length > 0 ? facts : undefined;
}

function sanitizeDeceasedPerson(fallbackId: string, value: unknown): PublicPerson | null {
  const rec = asRecord(value);
  if (!rec) return null;
  // Strict privacy gate: only explicitly deceased individuals are permitted.
  if (rec.deceased !== true) return null;

  const id = asNonEmptyString(rec.id) ?? asNonEmptyString(fallbackId);
  if (!id) return null;

  const sexRaw = asNonEmptyString(rec.sex);
  const sex: 'M' | 'F' | 'U' = sexRaw === 'M' || sexRaw === 'F' ? sexRaw : 'U';

  const person: PublicPerson = {
    id,
    firstName: asNonEmptyString(rec.firstName) ?? '',
    lastName: asNonEmptyString(rec.lastName) ?? '',
    sex,
    deceased: true,
  };

  const firstNameHe = asNonEmptyString(rec.firstNameHe);
  const lastNameHe = asNonEmptyString(rec.lastNameHe);
  const middleName = asNonEmptyString(rec.middleName);
  const middleNameHe = asNonEmptyString(rec.middleNameHe);
  const nickname = asNonEmptyString(rec.nickname);
  const nicknameHe = asNonEmptyString(rec.nicknameHe);
  const marriedName = asNonEmptyString(rec.marriedName);
  const marriedNameHe = asNonEmptyString(rec.marriedNameHe);
  const nativeLang = asNonEmptyString(rec.nativeLang);
  const birth = sanitizeLifeEvent(rec.birth);
  const death = sanitizeDeathEvent(rec.death);
  const burial = sanitizeLifeEvent(rec.burial);
  const photo = asSafeHttpUrl(rec.photo);
  const bio = asNonEmptyString(rec.bio);
  const facts = sanitizeFacts(rec.facts);
  const documents = sanitizeDocuments(rec.documents);

  if (firstNameHe) person.firstNameHe = firstNameHe;
  if (lastNameHe) person.lastNameHe = lastNameHe;
  if (middleName) person.middleName = middleName;
  if (middleNameHe) person.middleNameHe = middleNameHe;
  if (nickname) person.nickname = nickname;
  if (nicknameHe) person.nicknameHe = nicknameHe;
  if (marriedName) person.marriedName = marriedName;
  if (marriedNameHe) person.marriedNameHe = marriedNameHe;
  if (nativeLang) person.nativeLang = nativeLang;
  if (birth) person.birth = birth;
  if (death) person.death = death;
  if (burial) person.burial = burial;
  if (photo) person.photo = photo;
  if (bio) person.bio = bio;
  if (facts) person.facts = facts;
  if (documents) person.documents = documents;

  return person;
}

export function formatDisplayName(person: PublicPerson): string {
  const latinParts = [person.firstName, person.middleName, person.lastName].filter(
    (part): part is string => Boolean(part && part.trim()),
  );
  if (latinParts.length > 0) {
    return latinParts.join(' ');
  }
  const native = formatNativeName(person);
  if (native) return native;
  return `Ancestor ${person.id}`;
}

export function formatNativeName(person: PublicPerson): string | undefined {
  const parts = [person.firstNameHe, person.middleNameHe, person.lastNameHe].filter(
    (part): part is string => Boolean(part && part.trim()),
  );
  return parts.length > 0 ? parts.join(' ') : undefined;
}

export function extractYear(dateStr?: string): string | undefined {
  if (!dateStr) return undefined;
  const match = dateStr.match(/\b(\d{4})\b/);
  return match ? match[1] : undefined;
}

export function formatLifeEvent(event?: PublicLifeEvent): string | undefined {
  if (!event) return undefined;
  const parts: string[] = [];
  if (event.date) {
    parts.push(event.qualifier ? `${event.qualifier} ${event.date}` : event.date);
  }
  if (event.place) {
    parts.push(event.place);
  }
  return parts.length > 0 ? parts.join(', ') : undefined;
}

export function formatLifespan(person: PublicPerson): string | undefined {
  const birthYear = extractYear(person.birth?.date);
  const deathYear = extractYear(person.death?.date);
  if (birthYear && deathYear) return `${birthYear}–${deathYear}`;
  if (birthYear) return `b. ${birthYear}`;
  if (deathYear) return `d. ${deathYear}`;
  return undefined;
}

function comparePeople(a: PublicPerson, b: PublicPerson): number {
  const nameDiff = formatDisplayName(a).localeCompare(formatDisplayName(b), 'en', {
    sensitivity: 'base',
  });
  if (nameDiff !== 0) return nameDiff;
  return a.id.localeCompare(b.id, 'en');
}

function addUniqueId(map: Map<string, Set<string>>, key: string, target: string): void {
  if (key === target) return;
  let set = map.get(key);
  if (!set) {
    set = new Set<string>();
    map.set(key, set);
  }
  set.add(target);
}

/**
 * Sanitizes a raw `guest_tree()` JSON payload into a strictly deceased-only
 * public tree model with deceased-only family links.
 */
export function sanitizePublicTree(raw: unknown): PublicTree {
  const root = asRecord(raw);
  const deceased = new Map<string, PublicPerson>();

  const peopleObj = root ? asRecord(root.people) : null;
  if (peopleObj) {
    for (const [key, value] of Object.entries(peopleObj)) {
      const person = sanitizeDeceasedPerson(key, value);
      if (person) {
        deceased.set(person.id, person);
      }
    }
  }

  const parentIds = new Map<string, Set<string>>();
  const spouseIds = new Map<string, Set<string>>();
  const childIds = new Map<string, Set<string>>();

  const unionsObj = root ? asRecord(root.unions) : null;
  if (unionsObj) {
    for (const unionValue of Object.values(unionsObj)) {
      const unionRec = asRecord(unionValue);
      if (!unionRec) continue;

      const partners = Array.isArray(unionRec.partners)
        ? unionRec.partners.filter((id): id is string => typeof id === 'string' && deceased.has(id))
        : [];
      const children = Array.isArray(unionRec.children)
        ? unionRec.children.filter((id): id is string => typeof id === 'string' && deceased.has(id))
        : [];

      for (const p1 of partners) {
        for (const p2 of partners) {
          addUniqueId(spouseIds, p1, p2);
        }
        for (const child of children) {
          addUniqueId(childIds, p1, child);
          addUniqueId(parentIds, child, p1);
        }
      }
    }
  }

  const deceasedList = Array.from(deceased.values()).sort(comparePeople);
  const relatives = new Map<string, PublicRelatives>();

  const resolveList = (ids?: Set<string>): PublicPerson[] => {
    if (!ids || ids.size === 0) return [];
    const list: PublicPerson[] = [];
    for (const id of ids) {
      const person = deceased.get(id);
      if (person) list.push(person);
    }
    return list.sort(comparePeople);
  };

  for (const person of deceasedList) {
    relatives.set(person.id, {
      parents: resolveList(parentIds.get(person.id)),
      spouses: resolveList(spouseIds.get(person.id)),
      children: resolveList(childIds.get(person.id)),
    });
  }

  const rawHome = root ? asNonEmptyString(root.home) : undefined;
  const homePersonId = rawHome && deceased.has(rawHome) ? rawHome : null;

  return {
    deceased,
    deceasedList,
    relatives,
    homePersonId,
  };
}

/**
 * Fetches the public tree exclusively via Supabase's `guest_tree()` RPC using
 * the public anon/publishable key.
 */
export async function fetchPublicTree(
  env: Pick<Env, 'SUPABASE_URL' | 'SUPABASE_PUBLISHABLE_KEY'>,
  fetchImpl: typeof fetch = fetch,
): Promise<PublicTree> {
  const baseUrl = env.SUPABASE_URL?.trim().replace(/\/+$/, '');
  const publishableKey = env.SUPABASE_PUBLISHABLE_KEY?.trim();

  if (!baseUrl || !publishableKey) {
    throw new Error('Supabase public configuration is missing.');
  }

  const rpcUrl = `${baseUrl}/rest/v1/rpc/guest_tree`;
  const init: RequestInit = {
    method: 'POST',
    headers: {
      apikey: publishableKey,
      Authorization: `Bearer ${publishableKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: '{}',
  };

  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    init.signal = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS);
  }

  const response = await fetchImpl(rpcUrl, init);
  if (!response.ok) {
    throw new Error(`guest_tree RPC failed with HTTP ${response.status}`);
  }

  const payload: unknown = await response.json();
  return sanitizePublicTree(payload);
}
