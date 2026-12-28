/**
 * Cross-Tree Connection Finder — Multi-script Transliteration, Phonetic Keys & Scoring (Issue #28).
 *
 * IRON PRIVACY GUARDRAIL:
 * Only deceased individuals (`deceased === true`) are eligible for cross-tree matching.
 * Living individuals are strictly filtered out before any key generation or comparison.
 */

export interface MatchablePerson {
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
  /** Deceased relatives' names only */
  spouses?: string[];
  children?: string[];
  parents?: string[];
}

export interface MatchReason {
  kind: 'match' | 'difference';
  attribute: 'name' | 'birthDate' | 'deathDate' | 'place' | 'spouse' | 'children' | 'parents' | 'sex';
  detail: string;
  weight: number;
}

export interface MatchCandidate {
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

/**
 * Transliterates Hebrew, Arabic, Cyrillic, and accented Latin strings into
 * lowercase ASCII Latin for cross-script genealogical comparison.
 */
export function transliterateToLatin(input: string | null | undefined): string {
  if (!input) return '';
  // Normalize Unicode and strip combining marks (Hebrew niqqud, Arabic harakat, Latin accents)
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

/**
 * Generates a genealogical phonetic key (inspired by Beider-Morse / Daitch-Mokotoff)
 * so cross-script and regional spelling variants match (e.g. Chaim/Haim/חיים,
 * Yosef/Joseph/יוסף, Cohen/Kohn/כהן, Mizrachi/Mizrahi/מזרחי, Shmuel/Samuel/שמואל).
 */
export function phoneticKey(input: string | null | undefined): string {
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
      // Strip leading silent 'h' on longer words (e.g. Haim / Chaim -> aim / m)
      if (w.length > 2 && w.startsWith('h')) w = w.slice(1);
      // Remove interior vowels so Hebrew/Arabic vowelless transliterations match Latin spellings
      w = w.replace(/[aeiou]/g, '');
      // Collapse consecutive duplicate consonants
      w = w.replace(/(.)\1+/g, '$1');
      return w;
    })
    .filter(Boolean)
    .join('');
}

/** Strict deceased-only guard. */
export function isEligibleForMatching(person: Pick<MatchablePerson, 'deceased'>): boolean {
  return person.deceased === true;
}

/** Extracts a 4-digit year from partial/full genealogical dates (e.g. "1896-04-12" -> 1896). */
export function extractYear(dateStr: string | null | undefined): number | null {
  if (!dateStr) return null;
  const m = String(dateStr).match(/\b(1[0-9]{3}|20[0-2][0-9])\b/);
  return m ? Number(m[1]) : null;
}

function normalizedNameVariants(first?: string | null, firstNative?: string | null): string[] {
  const raw = [first, firstNative].filter((v): v is string => Boolean(v && v.trim()));
  const out = new Set<string>();
  for (const r of raw) {
    const lat = transliterateToLatin(r);
    if (lat) out.add(lat);
  }
  return [...out];
}

function surnameVariants(p: MatchablePerson): string[] {
  const raw = [p.lastName, p.lastNameHe, p.marriedName, p.marriedNameHe].filter(
    (v): v is string => Boolean(v && v.trim()),
  );
  const out = new Set<string>();
  for (const r of raw) {
    const lat = transliterateToLatin(r);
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

/**
 * Generates blocking keys for a deceased person so cross-tree matching
 * avoids O(N^2) pairwise comparison across large tree populations.
 */
export function blockingKeysForPerson(p: MatchablePerson): string[] {
  if (!isEligibleForMatching(p)) return [];
  const keys = new Set<string>();
  const firstKeys = normalizedNameVariants(p.firstName, p.firstNameHe)
    .map((v) => phoneticKey(v.split(' ')[0]))
    .filter((k) => k.length >= 2);
  const lastKeys = surnameVariants(p)
    .map((v) => phoneticKey(v))
    .filter((k) => k.length >= 2);
  const birthDecade = extractYear(p.birthDate);
  const decadeTag = birthDecade ? String(Math.floor(birthDecade / 10) * 10) : null;

  for (const lk of lastKeys) {
    for (const fk of firstKeys) {
      keys.add(`fl:${fk}:${lk}`);
    }
    if (decadeTag) keys.add(`ld:${lk}:${decadeTag}`);
  }
  // Fallback for records with only a given name + birth decade
  if (lastKeys.length === 0 && decadeTag) {
    for (const fk of firstKeys) keys.add(`fd:${fk}:${decadeTag}`);
  }
  return [...keys];
}

/**
 * Scores a pair of deceased individuals from two distinct trees (0-100) and produces
 * a human-readable "Why we think so" breakdown of matches and differences.
 */
export function scorePersonPair(source: MatchablePerson, target: MatchablePerson): MatchCandidate | null {
  if (!isEligibleForMatching(source) || !isEligibleForMatching(target)) return null;
  if (source.tree_id === target.tree_id) return null;

  const reasons: MatchReason[] = [];
  let score = 0;

  // 1. Sex compatibility (mismatch is a strong negative signal unless one is Unknown)
  if (source.sex && target.sex && source.sex !== 'U' && target.sex !== 'U' && source.sex !== target.sex) {
    return null;
  }

  // 2. Given name comparison (up to 25 pts)
  const srcFirst = normalizedNameVariants(source.firstName, source.firstNameHe);
  const tgtFirst = normalizedNameVariants(target.firstName, target.firstNameHe);
  const exactFirst = srcFirst.some((a) => tgtFirst.includes(a));
  const srcFirstPk = new Set(srcFirst.map((v) => phoneticKey(v.split(' ')[0])).filter(Boolean));
  const tgtFirstPk = new Set(tgtFirst.map((v) => phoneticKey(v.split(' ')[0])).filter(Boolean));
  const phoneticFirst = [...srcFirstPk].some((k) => tgtFirstPk.has(k));

  if (exactFirst) {
    score += 25;
    reasons.push({
      kind: 'match',
      attribute: 'name',
      detail: `Given name matches (${source.firstName || source.firstNameHe} / ${target.firstName || target.firstNameHe})`,
      weight: 25,
    });
  } else if (phoneticFirst) {
    score += 20;
    reasons.push({
      kind: 'match',
      attribute: 'name',
      detail: `Given name matches phonetically across spellings/scripts (${source.firstName || source.firstNameHe} ~ ${target.firstName || target.firstNameHe})`,
      weight: 20,
    });
  } else {
    reasons.push({
      kind: 'difference',
      attribute: 'name',
      detail: `Given names differ (${source.firstName || '?'} vs ${target.firstName || '?'})`,
      weight: -15,
    });
    score -= 15;
  }

  // 3. Surname / married name comparison (up to 25 pts)
  const srcLast = surnameVariants(source);
  const tgtLast = surnameVariants(target);
  const exactLast = srcLast.some((a) => tgtLast.includes(a));
  const srcLastPk = new Set(srcLast.map(phoneticKey).filter(Boolean));
  const tgtLastPk = new Set(tgtLast.map(phoneticKey).filter(Boolean));
  const phoneticLast = [...srcLastPk].some((k) => tgtLastPk.has(k));

  if (exactLast) {
    score += 25;
    reasons.push({
      kind: 'match',
      attribute: 'name',
      detail: `Surname matches (${source.lastName || source.lastNameHe})`,
      weight: 25,
    });
  } else if (phoneticLast) {
    score += 20;
    reasons.push({
      kind: 'match',
      attribute: 'name',
      detail: `Surname matches phonetically (${source.lastName || source.lastNameHe} ~ ${target.lastName || target.lastNameHe})`,
      weight: 20,
    });
  } else if (srcLast.length > 0 && tgtLast.length > 0) {
    score -= 15;
    reasons.push({
      kind: 'difference',
      attribute: 'name',
      detail: `Surnames differ (${source.lastName || '?'} vs ${target.lastName || '?'})`,
      weight: -15,
    });
  }

  // 4. Birth year comparison (up to 18 pts)
  const b1 = extractYear(source.birthDate);
  const b2 = extractYear(target.birthDate);
  if (b1 && b2) {
    const diff = Math.abs(b1 - b2);
    if (diff === 0) {
      score += 18;
      reasons.push({ kind: 'match', attribute: 'birthDate', detail: `Same birth year (${b1})`, weight: 18 });
    } else if (diff <= 2) {
      score += 13;
      reasons.push({ kind: 'match', attribute: 'birthDate', detail: `Birth years within ${diff} yr (${b1} vs ${b2})`, weight: 13 });
    } else if (diff <= 5) {
      score += 5;
      reasons.push({ kind: 'difference', attribute: 'birthDate', detail: `Birth years ${diff} years apart (${b1} vs ${b2})`, weight: 5 });
    } else {
      score -= 20;
      reasons.push({ kind: 'difference', attribute: 'birthDate', detail: `Birth years differ significantly (${b1} vs ${b2})`, weight: -20 });
    }
  }

  // 5. Death year comparison (up to 12 pts)
  const d1 = extractYear(source.deathDate);
  const d2 = extractYear(target.deathDate);
  if (d1 && d2) {
    const diff = Math.abs(d1 - d2);
    if (diff === 0) {
      score += 12;
      reasons.push({ kind: 'match', attribute: 'deathDate', detail: `Same death year (${d1})`, weight: 12 });
    } else if (diff <= 2) {
      score += 8;
      reasons.push({ kind: 'match', attribute: 'deathDate', detail: `Death years within ${diff} yr (${d1} vs ${d2})`, weight: 8 });
    } else if (diff > 5) {
      score -= 15;
      reasons.push({ kind: 'difference', attribute: 'deathDate', detail: `Death years differ (${d1} vs ${d2})`, weight: -15 });
    }
  }

  // 6. Place overlap (birth or death place, up to 10 pts)
  const srcPlaces = new Set([...placeTokens(source.birthPlace), ...placeTokens(source.deathPlace)]);
  const tgtPlaces = new Set([...placeTokens(target.birthPlace), ...placeTokens(target.deathPlace)]);
  const sharedPlaces = [...srcPlaces].filter((tok) => tgtPlaces.has(tok));
  if (sharedPlaces.length > 0) {
    const pts = Math.min(10, 6 + sharedPlaces.length * 2);
    score += pts;
    reasons.push({
      kind: 'match',
      attribute: 'place',
      detail: `Shared location (${sharedPlaces.slice(0, 3).join(', ')})`,
      weight: pts,
    });
  }

  // 7. Deceased spouse overlap (up to 10 pts)
  const srcSpouses = listPhoneticSet(source.spouses);
  const tgtSpouses = listPhoneticSet(target.spouses);
  const sharedSpouses = [...srcSpouses].filter((k) => tgtSpouses.has(k));
  if (sharedSpouses.length > 0) {
    score += 10;
    reasons.push({
      kind: 'match',
      attribute: 'spouse',
      detail: `Matching deceased spouse (${source.spouses?.[0] ?? ''} / ${target.spouses?.[0] ?? ''})`,
      weight: 10,
    });
  }

  // 8. Deceased children & parents overlap (up to 10 pts)
  const srcChildren = listPhoneticSet(source.children);
  const tgtChildren = listPhoneticSet(target.children);
  const sharedChildren = [...srcChildren].filter((k) => tgtChildren.has(k));
  if (sharedChildren.length > 0) {
    const pts = Math.min(8, sharedChildren.length * 4);
    score += pts;
    reasons.push({
      kind: 'match',
      attribute: 'children',
      detail: `${sharedChildren.length} matching deceased child name(s)`,
      weight: pts,
    });
  }

  const srcParents = listPhoneticSet(source.parents);
  const tgtParents = listPhoneticSet(target.parents);
  const sharedParents = [...srcParents].filter((k) => tgtParents.has(k));
  if (sharedParents.length > 0) {
    const pts = Math.min(8, sharedParents.length * 4);
    score += pts;
    reasons.push({
      kind: 'match',
      attribute: 'parents',
      detail: `${sharedParents.length} matching deceased parent name(s)`,
      weight: pts,
    });
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const srcKeys = new Set(blockingKeysForPerson(source));
  const sharedKeys = blockingKeysForPerson(target).filter((k) => srcKeys.has(k));

  return {
    source,
    target,
    score: clamped,
    needsAiVerification: clamped >= 55 && clamped < 80,
    reasons,
    sharedKeys,
  };
}

/**
 * Runs blocked cross-tree matching over a pool of people.
 * Strictly filters out living individuals first.
 */
export function findCrossTreeCandidates(
  people: MatchablePerson[],
  minScore = 55,
): MatchCandidate[] {
  const deceased = people.filter(isEligibleForMatching);
  const buckets = new Map<string, MatchablePerson[]>();

  for (const p of deceased) {
    for (const key of blockingKeysForPerson(p)) {
      const list = buckets.get(key) ?? [];
      list.push(p);
      buckets.set(key, list);
    }
  }

  const seenPairs = new Set<string>();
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
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);

        const match = scorePersonPair(first, second);
        if (match && match.score >= minScore) {
          candidates.push(match);
        }
      }
    }
  }

  return candidates.sort((a, b) => b.score - a.score);
}
