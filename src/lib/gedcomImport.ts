import type { FamilyData, LifeEvent, Person, Sex, Union } from '../types';

export type GedcomEncoding = 'UTF-8' | 'WINDOWS-1255' | 'ANSEL' | 'LATIN-1';

export interface GedcomImportPreview {
  data: FamilyData;
  homePersonId: string | null;
  encoding: GedcomEncoding;
  stats: {
    peopleCount: number;
    unionsCount: number;
    deceasedCount: number;
    livingCount: number;
  };
  warnings: string[];
  errors: string[];
}

/** Common ANSEL combining diacritics (byte precedes base ASCII letter in ANSEL, follows in Unicode). */
const ANSEL_COMBINING: Record<number, string> = {
  0xe1: '\u0300', // grave
  0xe2: '\u0301', // acute
  0xe3: '\u0302', // circumflex
  0xe4: '\u0303', // tilde
  0xe5: '\u0304', // macron
  0xe6: '\u0306', // breve
  0xe7: '\u0307', // dot above
  0xe8: '\u0308', // diaeresis / umlaut
  0xe9: '\u030c', // caron
  0xea: '\u030a', // ring above
  0xf0: '\u0327', // cedilla
  0xf1: '\u0328', // ogonek
};

const ANSEL_SPECIAL: Record<number, string> = {
  0xa1: 'Ł',
  0xa2: 'Ø',
  0xa3: 'Đ',
  0xa4: 'Þ',
  0xa5: 'Æ',
  0xa6: 'Œ',
  0xb1: 'ł',
  0xb2: 'ø',
  0xb3: 'đ',
  0xb4: 'þ',
  0xb5: 'æ',
  0xb6: 'œ',
  0xcf: 'ß',
};

function decodeAnsel(bytes: Uint8Array): string {
  let out = '';
  let pendingCombining = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (ANSEL_COMBINING[b]) {
      pendingCombining += ANSEL_COMBINING[b];
      continue;
    }
    const ch = b < 0x80 ? String.fromCharCode(b) : (ANSEL_SPECIAL[b] ?? String.fromCharCode(b));
    if (pendingCombining) {
      out += (ch + pendingCombining).normalize('NFC');
      pendingCombining = '';
    } else {
      out += ch;
    }
  }
  return out;
}

function decodeWindows1255(bytes: Uint8Array): string {
  try {
    return new TextDecoder('windows-1255').decode(bytes);
  } catch {
    // Fallback manual decoder for Windows-1255 Hebrew letters (0xE0..0xFA -> U+05D0..U+05EA)
    let out = '';
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      if (b >= 0xe0 && b <= 0xfa) out += String.fromCharCode(0x05d0 + (b - 0xe0));
      else out += String.fromCharCode(b);
    }
    return out;
  }
}

/** Detect and decode GEDCOM bytes supporting UTF-8 (with/without BOM), Windows-1255 (Hebrew), and ANSEL. */
export function decodeGedcomBytes(input: Uint8Array | ArrayBuffer): { text: string; encoding: GedcomEncoding } {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  // UTF-8 BOM
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'UTF-8' };
  }

  // Peek ASCII header (first 2 KB) for 1 CHAR <encoding>
  const headAscii = Array.from(bytes.subarray(0, Math.min(bytes.length, 2048)))
    .map((b) => (b < 0x80 ? String.fromCharCode(b) : ' '))
    .join('');
  const charMatch = headAscii.match(/^\s*1\s+CHAR\s+([^\r\n]+)/im);
  const declared = (charMatch?.[1] ?? '').trim().toUpperCase();

  if (declared.includes('ANSEL')) {
    return { text: decodeAnsel(bytes), encoding: 'ANSEL' };
  }
  if (declared.includes('1255') || declared.includes('HEBREW')) {
    return { text: decodeWindows1255(bytes), encoding: 'WINDOWS-1255' };
  }

  // Try strict UTF-8 first
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { text: utf8, encoding: 'UTF-8' };
  } catch {
    // Non-UTF-8 bytes: check if high bytes look like Windows-1255 Hebrew (0xE0..0xFA)
    let hebCount = 0;
    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] >= 0xe0 && bytes[i] <= 0xfa) hebCount++;
    }
    if (hebCount >= 4) {
      return { text: decodeWindows1255(bytes), encoding: 'WINDOWS-1255' };
    }
    return { text: new TextDecoder('iso-8859-1').decode(bytes), encoding: 'LATIN-1' };
  }
}

const MONTHS: Record<string, string> = {
  JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06',
  JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12',
};

/** Parse a GEDCOM date string (e.g., "ABT 12 MAR 1914", "BEF 1890", "1948") into LifeEvent fields. */
export function parseGedcomDate(raw: string): Pick<LifeEvent, 'date' | 'qualifier'> {
  let s = raw.trim().toUpperCase();
  let qualifier: LifeEvent['qualifier'];
  if (/^(ABT|ABOUT|EST|CAL)\b/.test(s)) {
    qualifier = 'about';
    s = s.replace(/^(ABT|ABOUT|EST|CAL)\s+/, '');
  } else if (/^BEF\b/.test(s)) {
    qualifier = 'before';
    s = s.replace(/^BEF\s+/, '');
  } else if (/^AFT\b/.test(s)) {
    qualifier = 'after';
    s = s.replace(/^AFT\s+/, '');
  }

  const dmy = s.match(/^(\d{1,2})\s+([A-Z]{3})\s+(\d{4})$/);
  if (dmy && MONTHS[dmy[2]]) {
    return { date: `${dmy[3]}-${MONTHS[dmy[2]]}-${dmy[1].padStart(2, '0')}`, ...(qualifier ? { qualifier } : {}) };
  }
  const my = s.match(/^([A-Z]{3})\s+(\d{4})$/);
  if (my && MONTHS[my[1]]) {
    return { date: `${my[2]}-${MONTHS[my[1]]}`, ...(qualifier ? { qualifier } : {}) };
  }
  const y = s.match(/(\d{4})/);
  if (y) {
    return { date: y[1], ...(qualifier ? { qualifier } : {}) };
  }
  return {};
}

function splitGedcomName(raw: string): { firstName: string; lastName: string } {
  const m = raw.match(/^(.*?)\/(.*?)\/(.*)$/);
  if (m) {
    const first = `${m[1]} ${m[3]}`.replace(/\s+/g, ' ').trim();
    const last = m[2].trim();
    return { firstName: first || 'Unknown', lastName: last };
  }
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { firstName: parts[0] || 'Unknown', lastName: '' };
  return { firstName: parts.slice(0, -1).join(' '), lastName: parts[parts.length - 1] };
}

function hasHebrew(s: string): boolean {
  return /[\u0590-\u05ff]/.test(s);
}

interface RawNode {
  level: number;
  xref?: string;
  tag: string;
  value: string;
  children: RawNode[];
}

function parseGedcomTree(text: string): { roots: RawNode[]; warnings: string[] } {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const roots: RawNode[] = [];
  const stack: RawNode[] = [];
  const warnings: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const m = line.match(/^(\d+)\s+(?:(@[^@]+@)\s+)?([A-Za-z0-9_]+)(?:\s+(.*))?$/);
    if (!m) {
      if (warnings.length < 10) warnings.push(`Line ${i + 1}: ignored malformed GEDCOM line.`);
      continue;
    }
    const level = Number(m[1]);
    const node: RawNode = {
      level,
      xref: m[2],
      tag: m[3].toUpperCase(),
      value: (m[4] ?? '').trim(),
      children: [],
    };
    if (level === 0) {
      roots.push(node);
      stack.length = 0;
      stack.push(node);
    } else {
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
      const parent = stack[stack.length - 1];
      if (parent) parent.children.push(node);
      stack.push(node);
    }
  }
  return { roots, warnings };
}

function readTextWithContinuations(node: RawNode): string {
  let out = node.value;
  for (const c of node.children) {
    if (c.tag === 'CONT') out += `\n${c.value}`;
    else if (c.tag === 'CONC') out += c.value;
  }
  return out.trim();
}

function parseEventNode(node: RawNode): LifeEvent {
  const ev: LifeEvent = {};
  for (const c of node.children) {
    if (c.tag === 'DATE' && c.value) Object.assign(ev, parseGedcomDate(c.value));
    if (c.tag === 'PLAC' && c.value) ev.place = c.value;
  }
  return ev;
}

/** Parse GEDCOM text (or bytes) into FamilyData with validation warnings/errors for preview-before-import. */
export function parseGedcom(input: string | Uint8Array | ArrayBuffer, idPrefix = 'ged'): GedcomImportPreview {
  const { text, encoding } =
    typeof input === 'string' ? { text: input, encoding: 'UTF-8' as GedcomEncoding } : decodeGedcomBytes(input);

  const { roots, warnings } = parseGedcomTree(text);
  const errors: string[] = [];

  if (!roots.length) {
    return {
      data: { people: {}, unions: {} },
      homePersonId: null,
      encoding,
      stats: { peopleCount: 0, unionsCount: 0, deceasedCount: 0, livingCount: 0 },
      warnings,
      errors: ['No valid GEDCOM records found in file.'],
    };
  }

  const xrefToPersonId = new Map<string, string>();
  const people: Record<string, Person> = {};
  const unions: Record<string, Union> = {};
  const currentYear = new Date().getFullYear();
  let indiIdx = 0;
  let famIdx = 0;

  // First pass: map all INDI xrefs to clean unique IDs
  for (const r of roots) {
    if (r.tag === 'INDI' && r.xref) {
      indiIdx++;
      xrefToPersonId.set(r.xref, `${idPrefix}-p${indiIdx}`);
    }
  }

  for (const r of roots) {
    if (r.tag !== 'INDI' || !r.xref) continue;
    const id = xrefToPersonId.get(r.xref)!;
    const person: Person = {
      id,
      firstName: 'Unknown',
      lastName: '',
      sex: 'U',
      deceased: false,
    };

    const nameNodes = r.children.filter((c) => c.tag === 'NAME');
    if (nameNodes.length > 0) {
      const primary = splitGedcomName(nameNodes[0].value);
      person.firstName = primary.firstName;
      person.lastName = primary.lastName;
      if (hasHebrew(nameNodes[0].value)) {
        person.firstNameHe = primary.firstName;
        person.lastNameHe = primary.lastName;
      }
      for (const sub of nameNodes[0].children) {
        if (sub.tag === 'GIVN' && sub.value) person.firstName = sub.value;
        if (sub.tag === 'SURN' && sub.value) person.lastName = sub.value;
        if (sub.tag === 'NICK' && sub.value) person.nickname = sub.value;
        if (sub.tag === '_MARNM' && sub.value) person.marriedName = sub.value;
        if (sub.tag === '_HEB' && sub.value) {
          const heb = splitGedcomName(sub.value);
          person.firstNameHe = heb.firstName;
          person.lastNameHe = heb.lastName;
        }
      }
      // Secondary NAME tag in Hebrew if present
      for (let k = 1; k < nameNodes.length; k++) {
        if (hasHebrew(nameNodes[k].value) && !person.firstNameHe) {
          const heb = splitGedcomName(nameNodes[k].value);
          person.firstNameHe = heb.firstName;
          person.lastNameHe = heb.lastName;
        }
      }
    } else {
      warnings.push(`Individual ${r.xref} is missing a NAME tag.`);
    }

    const notes: string[] = [];
    for (const c of r.children) {
      if (c.tag === 'SEX') {
        const sx = c.value.toUpperCase();
        person.sex = (sx === 'M' || sx === 'F' ? sx : 'U') as Sex;
      } else if (c.tag === 'BIRT') {
        const ev = parseEventNode(c);
        if (ev.date || ev.place) person.birth = ev;
      } else if (c.tag === 'DEAT') {
        person.deceased = true;
        const ev = parseEventNode(c);
        const caus = c.children.find((sub) => sub.tag === 'CAUS')?.value;
        if (ev.date || ev.place || caus) {
          person.death = { ...ev, ...(caus ? { cause: caus } : {}) };
        }
      } else if (c.tag === 'BURI') {
        person.deceased = true;
        const ev = parseEventNode(c);
        if (ev.date || ev.place) person.burial = ev;
      } else if (c.tag === 'NOTE') {
        const txt = readTextWithContinuations(c);
        if (txt && !txt.startsWith('@')) notes.push(txt);
      } else if (c.tag === '_UID' && c.value) {
        person.externalId = c.value;
      } else if (c.tag === '_MARNM' && c.value && !person.marriedName) {
        person.marriedName = c.value;
      } else if (c.tag === '_NICK' && c.value && !person.nickname) {
        person.nickname = c.value;
      }
    }

    if (notes.length) person.bio = notes.join('\n\n');

    // Heuristic: people born > 110 years ago are presumed deceased
    const birthYear = person.birth?.date ? Number(person.birth.date.slice(0, 4)) : NaN;
    if (!person.deceased && Number.isFinite(birthYear) && currentYear - birthYear > 110) {
      person.deceased = true;
    }

    people[id] = person;
  }

  for (const r of roots) {
    if (r.tag !== 'FAM') continue;
    famIdx++;
    const uid = `${idPrefix}-u${famIdx}`;
    const partners: string[] = [];
    const children: string[] = [];
    let marriage: LifeEvent | undefined;
    let divorce: LifeEvent | undefined;
    let divorced = false;
    let externalId: string | undefined;

    for (const c of r.children) {
      if ((c.tag === 'HUSB' || c.tag === 'WIFE') && c.value) {
        const pid = xrefToPersonId.get(c.value);
        if (pid && !partners.includes(pid)) partners.push(pid);
      } else if (c.tag === 'CHIL' && c.value) {
        const pid = xrefToPersonId.get(c.value);
        if (pid && !children.includes(pid)) children.push(pid);
      } else if (c.tag === 'MARR') {
        const ev = parseEventNode(c);
        if (ev.date || ev.place) marriage = ev;
      } else if (c.tag === 'DIV') {
        divorced = true;
        const ev = parseEventNode(c);
        if (ev.date || ev.place) divorce = ev;
      } else if (c.tag === '_UID' && c.value) {
        externalId = c.value;
      }
    }

    if (partners.length > 0 || children.length > 0) {
      unions[uid] = {
        id: uid,
        partners,
        children,
        kind: 'married',
        ...(marriage ? { marriage } : {}),
        ...(divorced ? { divorced: true } : {}),
        ...(divorce ? { divorce } : {}),
        ...(externalId ? { externalId } : {}),
      };
    }
  }

  const allPeople = Object.values(people);
  if (allPeople.length === 0) {
    errors.push('GEDCOM file contained no individuals (INDI records).');
  }
  const deceasedCount = allPeople.filter((p) => p.deceased).length;

  return {
    data: { people, unions },
    homePersonId: allPeople[0]?.id ?? null,
    encoding,
    stats: {
      peopleCount: allPeople.length,
      unionsCount: Object.keys(unions).length,
      deceasedCount,
      livingCount: allPeople.length - deceasedCount,
    },
    warnings,
    errors,
  };
}
