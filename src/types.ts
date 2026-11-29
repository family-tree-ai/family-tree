export type Sex = 'M' | 'F' | 'U';

/** Partial dates are common: "1963", "1963-10", "1963-10-28". */
export interface LifeEvent {
  date?: string;
  /** about / before / after — for uncertain dates */
  qualifier?: 'about' | 'before' | 'after';
  place?: string;
}

export interface Person {
  id: string;
  /** Names as written in the original records (usually Latin letters). lastName = birth surname. */
  firstName: string;
  lastName: string;
  /**
   * The native name: how the name is written in the person's own language and script, in `nativeLang`.
   * The keys keep their old "He" ending: these fields always held the Hebrew name, so a person without
   * `nativeLang` has a Hebrew native name. The same goes for middleNameHe, nicknameHe and marriedNameHe.
   */
  firstNameHe?: string;
  lastNameHe?: string;
  /** Middle name(s): further given names after the first name (e.g. "Caroline" in "Denise Caroline") */
  middleName?: string;
  middleNameHe?: string;
  /** What the family called them ("Momi", "Simi", "Alice") */
  nickname?: string;
  nicknameHe?: string;
  /** Surname after marriage (GEDCOM _MARNM); lastName stays the birth surname */
  marriedName?: string;
  marriedNameHe?: string;
  /** language of the native name (a code from NATIVE_LANGS, e.g. "ru"); missing = Hebrew */
  nativeLang?: string;
  sex: Sex;
  birth?: LifeEvent;
  death?: LifeEvent & { cause?: string };
  burial?: LifeEvent;
  /** true when the person is known to have died, even without a date */
  deceased: boolean;
  photo?: string;
  /** Photos and documents about the person (certificates, records, old pictures) */
  documents?: PersonDoc[];
  bio?: string;
  facts?: { label: string; value: string }[];
  /** Id from the source system (GEDCOM _UID), used for re-imports */
  externalId?: string;
}

/** A photo or document attached to a person. */
export interface PersonDoc {
  id: string;
  /** Storage address (a data: URL in the browser-only prototype and in research files) */
  url: string;
  /** file name used when downloading */
  name: string;
  kind: 'image' | 'pdf' | 'file';
  /** e.g. "Birth certificate, 1896" */
  title?: string;
  /** where it was found (archive page) */
  sourceUrl?: string;
  addedAt?: string;
  /** a saved copy of a research source page; never shown to guests (it may name living people) */
  fromSource?: boolean;
}

/** A couple (or single parent) and their children. */
export interface Union {
  id: string;
  partners: string[];
  children: string[];
  kind: 'married' | 'partners';
  marriage?: LifeEvent;
  divorced?: boolean;
  divorce?: LifeEvent;
  externalId?: string;
}

export interface FamilyData {
  people: Record<string, Person>;
  unions: Record<string, Union>;
}

export type Side = 'all' | 'father' | 'mother';

/** A piece of information found by web research, waiting for approval. */
export interface Finding {
  id: string;
  personId: string;
  personName?: string;
  type: 'field' | 'newPerson';
  /** for type 'field': birth.date, death.place, bio, fact, photo, document, firstNameHe, ...
   *  'document' takes a value of { url, name?, kind?, title?, sourceUrl? } and is added to the person's documents. */
  field?: string;
  /** for type 'newPerson' */
  relation?: 'parent' | 'child' | 'partner' | 'sibling';
  value: unknown;
  current?: unknown;
  /** older findings: a rough level; newer ones are scored from `evidence` (see lib/score.ts) */
  confidence: 'high' | 'medium' | 'low';
  /** what the source is and how well it fits: the percentage is worked out from this */
  evidence?: Evidence;
  sourceTitle?: string;
  sourceUrl?: string;
  /** the words in the source that say it (copied from the page or document) */
  sourceQuote?: string;
  /** a saved copy of the source page (PDF), added to the person's documents when the finding is approved.
   *  In research files `url` is "local:<file>" (src/data/sources.local/); in the cloud it is a Storage address. */
  sourceCopy?: { url: string; name?: string; title?: string };
  note?: string;
  /** who proposed it ("research" = automatic web research) and when (YYYY-MM-DD) */
  foundBy?: string;
  foundAt?: string;
  /** cloud: the admin who uploaded it and when */
  addedBy?: string;
  addedAt?: string;
}

/**
 * The facts a finding's percentage is calculated from (lib/score.ts):
 * what kind of source it is, whether the source really is about this person, whether it says what is proposed.
 */
export interface Evidence {
  /** record = civil / religious / official register; grave = headstone or burial register;
   *  publication = book, newspaper, memorial site; family = family document or testimony;
   *  tree = a family tree compiled by someone (Geni, Geneanet); inference = deduced, not written anywhere */
  kind: 'record' | 'grave' | 'publication' | 'family' | 'tree' | 'inference';
  /** what in the source identifies the person and agrees with the tree */
  name?: boolean;
  dates?: boolean;
  place?: boolean;
  /** relatives the source names who match the tree (parents, partner, children) */
  relatives?: number;
  /** the proposed value itself was found written in the source */
  stated?: boolean;
  /** other independent sources that say the same */
  corroborated?: number;
  /** hard to read, or the source itself is unsure ("?", "about", "probably") */
  unclear?: boolean;
  /** disagrees with what the tree already says */
  conflicts?: boolean;
  /** an admin opened the source and confirmed it names the person and says what is proposed */
  checkedBy?: string;
  checkedAt?: string;
}

export type Decision = 'approved' | 'rejected';

/** What we remember about each review decision so it can be undone. */
export interface DecisionRecord {
  d: Decision;
  personBefore?: Person;
  createdIds?: string[];
  /** who decided (user id; "local" in the browser-only prototype) and when (ISO time) */
  by?: string;
  at?: string;
}
