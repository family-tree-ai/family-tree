import type { FamilyData, Finding, Person, PersonDoc, Union } from '../types';
import { addRelative, applyFinding, blankPerson, docKind, newId, toPersonDoc, updateUnion, upsertPerson, type RelativeKind } from './ops';
import { diffData } from './diff';

export type FileAdditionMode = 'document' | 'portrait' | 'portrait_and_doc' | 'multi_doc';

export type FileProposalKind =
  | 'attach_document'
  | 'set_portrait'
  | 'attach_multi'
  | 'field_update'
  | 'new_person';

export type FileProposalDecision = 'pending' | 'accepted' | 'skipped' | 'applied' | 'submitted';

export type ConfidenceBand = 'high' | 'medium' | 'low';

export interface ExtractedFileClues {
  documentType: string;
  summary: string;
  ocrExcerpt: string;
  names: string[];
  dates: string[];
  places: string[];
  relationships: string[];
}

export interface FileUploadProposalItem {
  id: string;
  fileId: string;
  proposalKind: FileProposalKind;
  targetPersonIds: string[];
  confidenceScore: number;
  title: string;
  reasoning: string;
  decision: FileProposalDecision;
  additionMode?: FileAdditionMode;
  docTitle?: string;
  field?: string;
  currentValue?: string;
  proposedValue?: string | { label: string; value: string };
  anchorPersonId?: string;
  relation?: RelativeKind;
  newPerson?: Partial<Person>;
}

export interface StagedUploadItem {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  status: 'staged' | 'analyzing' | 'ready' | 'committed' | 'purged' | 'failed';
  progressPct: number;
  previewUrl?: string;
  storagePath?: string;
  committedUrl?: string;
  extractedClues?: ExtractedFileClues;
  errorMessage?: string;
  /** In local/demo mode, keep the raw File/Blob for deferred conversion on explicit confirmation. */
  localFile?: File;
}

export interface PrivacyFilteredPersonContext {
  id: string;
  name: string;
  nativeName?: string;
  marriedName?: string;
  sex: Person['sex'];
  living: boolean;
  birth?: { date?: string; place?: string };
  death?: { date?: string; place?: string };
  burial?: { date?: string; place?: string };
  hasPhoto?: boolean;
}

export interface PersonMatchCandidate {
  personId: string;
  score: number;
  reasons: string[];
}

/** Map a 0-100 confidence score to the app's Strong / Review / Weak band (mirrors score.ts). */
export function confidenceBand(score: number): ConfidenceBand {
  if (score >= 80) return 'high';
  if (score >= 55) return 'medium';
  return 'low';
}

/**
 * Build a strictly privacy-filtered summary of the tree for AI analysis:
 * - Living individuals expose ONLY id, names, sex, and `living: true` (zero dates, places, bios, facts, photos, or docs).
 * - Deceased individuals expose dates/places and `hasPhoto`.
 * - When `focusPersonId` is set, that person and their immediate family are placed first.
 */
export function buildPrivacyFilteredTreeSummary(
  data: FamilyData,
  focusPersonId?: string | null,
): PrivacyFilteredPersonContext[] {
  const focusNeighbors = new Set<string>();
  if (focusPersonId && data.people[focusPersonId]) {
    focusNeighbors.add(focusPersonId);
    for (const u of Object.values(data.unions)) {
      const members = [...u.partners, ...u.children];
      if (members.includes(focusPersonId)) {
        for (const m of members) focusNeighbors.add(m);
      }
    }
  }

  const ordered = Object.values(data.people).sort((a, b) => {
    const af = focusNeighbors.has(a.id) ? 0 : 1;
    const bf = focusNeighbors.has(b.id) ? 0 : 1;
    if (af !== bf) return af - bf;
    return a.id.localeCompare(b.id);
  });

  return ordered.map((p): PrivacyFilteredPersonContext => {
    const name = [p.firstName, p.lastName].filter(Boolean).join(' ').trim() || p.id;
    const nativeName = [p.firstNameHe, p.lastNameHe].filter(Boolean).join(' ').trim() || undefined;
    const marriedName = p.marriedName || p.marriedNameHe || undefined;

    if (!p.deceased) {
      return {
        id: p.id,
        name,
        ...(nativeName ? { nativeName } : {}),
        ...(marriedName ? { marriedName } : {}),
        sex: p.sex,
        living: true,
      };
    }

    return {
      id: p.id,
      name,
      ...(nativeName ? { nativeName } : {}),
      ...(marriedName ? { marriedName } : {}),
      sex: p.sex,
      living: false,
      ...(p.birth ? { birth: { date: p.birth.date, place: p.birth.place } } : {}),
      ...(p.death ? { death: { date: p.death.date, place: p.death.place } } : {}),
      ...(p.burial ? { burial: { date: p.burial.date, place: p.burial.place } } : {}),
      hasPhoto: Boolean(p.photo),
    };
  });
}

function normToken(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function personNameTokens(p: Person): string[] {
  const raw = [
    p.firstName,
    p.lastName,
    p.middleName,
    p.nickname,
    p.marriedName,
    p.firstNameHe,
    p.lastNameHe,
    p.middleNameHe,
    p.nicknameHe,
    p.marriedNameHe,
  ].filter(Boolean) as string[];
  const tokens = new Set<string>();
  for (const r of raw) {
    const n = normToken(r);
    if (!n) continue;
    tokens.add(n);
    for (const part of n.split(' ')) {
      if (part.length >= 2) tokens.add(part);
    }
  }
  return [...tokens];
}

function extractYears(values: string[]): string[] {
  const out = new Set<string>();
  for (const v of values) {
    const matches = v.match(/\b(1[6-9]\d{2}|20[0-2]\d)\b/g);
    if (matches) {
      for (const y of matches) out.add(y);
    }
  }
  return [...out];
}

/**
 * Score existing tree people against extracted file clues (multi-script names, years, places, focus branch).
 */
export function matchCluesToPeople(
  clues: ExtractedFileClues,
  data: FamilyData,
  focusPersonId?: string | null,
): PersonMatchCandidate[] {
  const corpus = normToken([clues.summary, clues.ocrExcerpt, ...clues.names, ...clues.places, ...clues.relationships].join(' '));
  const clueYears = extractYears([...clues.dates, clues.ocrExcerpt, clues.summary]);
  const focusNeighbors = new Set<string>();
  if (focusPersonId) {
    focusNeighbors.add(focusPersonId);
    for (const u of Object.values(data.unions)) {
      const m = [...u.partners, ...u.children];
      if (m.includes(focusPersonId)) m.forEach((id) => focusNeighbors.add(id));
    }
  }

  const results: PersonMatchCandidate[] = [];

  for (const p of Object.values(data.people)) {
    let score = 0;
    const reasons: string[] = [];

    const first = normToken(p.firstName || p.firstNameHe || '');
    const last = normToken(p.lastName || p.lastNameHe || '');
    const married = normToken(p.marriedName || p.marriedNameHe || '');
    const full = [first, last].filter(Boolean).join(' ');
    const fullNative = normToken([p.firstNameHe, p.lastNameHe].filter(Boolean).join(' '));

    if (full && full.length >= 4 && corpus.includes(full)) {
      score += 58;
      reasons.push(`Full name "${[p.firstName, p.lastName].filter(Boolean).join(' ')}" appears in file clues`);
    } else if (fullNative && fullNative.length >= 3 && corpus.includes(fullNative)) {
      score += 58;
      reasons.push(`Native name "${[p.firstNameHe, p.lastNameHe].filter(Boolean).join(' ')}" appears in file clues`);
    } else {
      const tokens = personNameTokens(p);
      const matchedFirst = first && first.length >= 2 && corpus.includes(first);
      const matchedLast = (last && last.length >= 2 && corpus.includes(last)) || (married && married.length >= 2 && corpus.includes(married));
      if (matchedFirst && matchedLast) {
        score += 48;
        reasons.push('Given name and surname both match extracted clues');
      } else if (matchedFirst) {
        score += 24;
        reasons.push(`Given name "${p.firstName || p.firstNameHe}" appears in clues`);
      } else if (matchedLast) {
        score += 18;
        reasons.push(`Family surname "${p.lastName || p.lastNameHe || p.marriedName}" appears in clues`);
      } else if (tokens.some((tok) => tok.length >= 4 && corpus.includes(tok))) {
        score += 16;
        reasons.push('Partial name token match');
      }
    }

    // Match birth/death years for deceased profiles
    if (p.deceased && clueYears.length > 0) {
      const bYear = p.birth?.date?.slice(0, 4);
      const dYear = p.death?.date?.slice(0, 4);
      if (bYear && clueYears.includes(bYear)) {
        score += 22;
        reasons.push(`Birth year ${bYear} matches date in file`);
      }
      if (dYear && clueYears.includes(dYear)) {
        score += 22;
        reasons.push(`Death year ${dYear} matches date in file`);
      }
    }

    // Match places for deceased profiles
    if (p.deceased && clues.places.length > 0) {
      const personPlaces = [p.birth?.place, p.death?.place, p.burial?.place]
        .filter(Boolean)
        .map((pl) => normToken(pl!));
      for (const cp of clues.places) {
        const ncp = normToken(cp);
        if (ncp.length >= 3 && personPlaces.some((pp) => pp.includes(ncp) || ncp.includes(pp))) {
          score += 14;
          reasons.push(`Place "${cp}" matches profile life events`);
          break;
        }
      }
    }

    // Branch focus boost
    if (focusPersonId && p.id === focusPersonId) {
      score += 14;
      reasons.push('Selected branch focus person');
    } else if (focusNeighbors.has(p.id)) {
      score += 8;
      reasons.push('Immediate relative of focused branch');
    }

    if (score >= 22) {
      results.push({
        personId: p.id,
        score: Math.min(96, score),
        reasons,
      });
    }
  }

  return results.sort((a, b) => b.score - a.score);
}

/** Compute the current value of a proposed field for `Current -> Proposed` diff rendering. */
export function describeCurrentFieldValue(
  data: FamilyData,
  personId: string | undefined,
  field: string | undefined,
): string {
  if (!personId || !field) return '';
  const p = data.people[personId];
  if (!p) return '';
  if (field === 'birth.date') return p.birth?.date ?? '';
  if (field === 'birth.place') return p.birth?.place ?? '';
  if (field === 'death.date') return p.death?.date ?? '';
  if (field === 'death.place') return p.death?.place ?? '';
  if (field === 'burial.date') return p.burial?.date ?? '';
  if (field === 'burial.place') return p.burial?.place ?? '';
  if (field === 'bio') return p.bio ? p.bio.slice(0, 120) : '';
  if (field === 'photo') return p.photo ? 'Existing portrait' : '';
  if (field === 'union.marriage.date' || field === 'union.marriage.place') {
    const u = Object.values(data.unions).find((un) => un.partners.includes(personId));
    if (!u) return '';
    return field === 'union.marriage.date' ? (u.marriage?.date ?? '') : (u.marriage?.place ?? '');
  }
  return '';
}

function humanizeFileTitle(fileName: string): string {
  return fileName
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Deterministic local/offline analyzer used in local prototype / sample demo mode
 * (and unit tests) so users can inspect the full Upload -> Analyze -> Review -> Apply flow.
 */
export function analyzeFileLocally(
  file: { id: string; fileName: string; mimeType: string; textContent?: string },
  data: FamilyData,
  opts: { focusPersonId?: string | null; contextNote?: string } = {},
): { clues: ExtractedFileClues; proposals: FileUploadProposalItem[] } {
  const lower = `${file.fileName} ${opts.contextNote ?? ''} ${file.textContent ?? ''}`.toLowerCase();
  const isImage = file.mimeType.startsWith('image/');
  const isPortraitHint = isImage && /(portrait|headshot|photo|pic|selfie|face|studio)/i.test(lower);
  const isMarriageHint = /(marriage|wedding|married|ketubah|bride|groom|spouse)/i.test(lower);
  const isBirthHint = /(birth|born|baptism|natal)/i.test(lower);
  const isDeathHint = /(death|died|obituary|grave|headstone|burial|cemetery|tombstone)/i.test(lower);

  const documentType = isMarriageHint
    ? 'marriage_certificate'
    : isBirthHint
      ? 'birth_certificate'
      : isDeathHint
        ? 'death_certificate'
        : isPortraitHint
          ? 'portrait'
          : file.mimeType === 'text/plain'
            ? 'letter'
            : 'other';

  const rawText = `${file.fileName.replace(/_+|(?<!\d)-|-(?!\d)/g, ' ')} ${opts.contextNote ?? ''} ${file.textContent ?? ''}`;
  const dateMatches = [...new Set(rawText.match(/\b(1[6-9]\d{2}|20[0-2]\d)(?:-\d{2}(?:-\d{2})?)?\b/g) ?? [])].sort(
    (a, b) => b.length - a.length,
  );

  // Collect any existing tree names mentioned in the filename, context note, or text content
  const normRaw = normToken(rawText);
  const foundNames: string[] = [];
  for (const p of Object.values(data.people)) {
    const full = [p.firstName, p.lastName].filter(Boolean).join(' ').trim();
    const native = [p.firstNameHe, p.lastNameHe].filter(Boolean).join(' ').trim();
    if (full && normRaw.includes(normToken(full))) foundNames.push(full);
    else if (native && normRaw.includes(normToken(native))) foundNames.push(native);
    else if (p.firstName && p.firstName.length >= 3 && normRaw.includes(normToken(p.firstName))) {
      foundNames.push(full || p.firstName);
    }
  }

  const clues: ExtractedFileClues = {
    documentType,
    summary: opts.contextNote?.trim()
      ? `${humanizeFileTitle(file.fileName)} — ${opts.contextNote.trim()}`
      : `Detected ${documentType.replace(/_/g, ' ')} from "${file.fileName}".`,
    ocrExcerpt: file.textContent?.trim()
      ? file.textContent.trim().slice(0, 360)
      : `File name & metadata clues: ${humanizeFileTitle(file.fileName)}${dateMatches.length ? ` · Dates: ${dateMatches.join(', ')}` : ''}`,
    names: [...new Set(foundNames)].slice(0, 6),
    dates: dateMatches.slice(0, 4),
    places: [],
    relationships: isMarriageHint ? ['Spouses / marriage record'] : [],
  };

  const matches = matchCluesToPeople(clues, data, opts.focusPersonId);
  const fallbackId = opts.focusPersonId && data.people[opts.focusPersonId]
    ? opts.focusPersonId
    : Object.keys(data.people)[0];
  const topTargets = matches.length > 0
    ? matches.slice(0, isMarriageHint ? 2 : 1)
    : fallbackId
      ? [{ personId: fallbackId, score: 45, reasons: ['Fallback target — review and override person before confirming'] }]
      : [];

  const proposals: FileUploadProposalItem[] = [];
  const suggestedTitle = humanizeFileTitle(file.fileName) || 'Family Record';

  if (topTargets.length > 0) {
    const primary = topTargets[0];
    const targetIds = isMarriageHint && topTargets.length > 1
      ? topTargets.map((m) => m.personId)
      : [primary.personId];
    const kind: FileProposalKind = isPortraitHint
      ? 'set_portrait'
      : targetIds.length > 1
        ? 'attach_multi'
        : 'attach_document';
    const additionMode: FileAdditionMode = isPortraitHint
      ? 'portrait_and_doc'
      : targetIds.length > 1
        ? 'multi_doc'
        : 'document';

    proposals.push({
      id: newId('FP'),
      fileId: file.id,
      proposalKind: kind,
      targetPersonIds: targetIds,
      confidenceScore: primary.score,
      title: isPortraitHint
        ? `Set as Profile Portrait (${suggestedTitle})`
        : targetIds.length > 1
          ? `Attach "${suggestedTitle}" to ${targetIds.length} relatives`
          : `Attach "${suggestedTitle}" as Document`,
      reasoning: primary.reasons.join('. '),
      decision: 'pending',
      additionMode,
      docTitle: suggestedTitle,
    });

    // Optional extracted date proposal if a clear year is found and missing on a deceased profile
    const targetPerson = data.people[primary.personId];
    if (targetPerson && targetPerson.deceased && dateMatches.length > 0) {
      const candidateDate = dateMatches[0];
      if (isBirthHint && targetPerson.birth?.date !== candidateDate) {
        proposals.push({
          id: newId('FP'),
          fileId: file.id,
          proposalKind: 'field_update',
          targetPersonIds: [primary.personId],
          confidenceScore: Math.max(55, primary.score - 6),
          title: `Update birth date to ${candidateDate}`,
          reasoning: `Birth record filename/text contains date ${candidateDate}.`,
          decision: 'pending',
          field: 'birth.date',
          currentValue: describeCurrentFieldValue(data, primary.personId, 'birth.date'),
          proposedValue: candidateDate,
        });
      } else if (isDeathHint && targetPerson.death?.date !== candidateDate) {
        proposals.push({
          id: newId('FP'),
          fileId: file.id,
          proposalKind: 'field_update',
          targetPersonIds: [primary.personId],
          confidenceScore: Math.max(55, primary.score - 6),
          title: `Update death date to ${candidateDate}`,
          reasoning: `Death/grave record filename/text contains date ${candidateDate}.`,
          decision: 'pending',
          field: 'death.date',
          currentValue: describeCurrentFieldValue(data, primary.personId, 'death.date'),
          proposedValue: candidateDate,
        });
      } else if (isMarriageHint) {
        const currentMarriage = describeCurrentFieldValue(data, primary.personId, 'union.marriage.date');
        if (currentMarriage !== candidateDate) {
          proposals.push({
            id: newId('FP'),
            fileId: file.id,
            proposalKind: 'field_update',
            targetPersonIds: [primary.personId],
            confidenceScore: Math.max(55, primary.score - 8),
            title: `Update marriage date to ${candidateDate}`,
            reasoning: `Marriage document clues reference ${candidateDate}.`,
            decision: 'pending',
            field: 'union.marriage.date',
            currentValue: currentMarriage,
            proposedValue: candidateDate,
          });
        }
      }
    }
  }

  return { clues, proposals };
}

/** Toggle/update a single proposal's decision state (`accepted` | `skipped` | `pending`). */
export function setProposalDecision(
  proposals: FileUploadProposalItem[],
  id: string,
  nextDecision: 'accepted' | 'skipped' | 'pending',
): FileUploadProposalItem[] {
  return proposals.map((p) => {
    if (p.id !== id) return p;
    const resolved = p.decision === nextDecision ? 'pending' : nextDecision;
    return { ...p, decision: resolved };
  });
}

/** Override target person(s) on a proposal before confirming. */
export function overrideProposalTargets(
  proposals: FileUploadProposalItem[],
  id: string,
  targetPersonIds: string[],
): FileUploadProposalItem[] {
  return proposals.map((p) => {
    if (p.id !== id) return p;
    const unique = [...new Set(targetPersonIds.filter(Boolean))];
    return {
      ...p,
      targetPersonIds: unique,
      anchorPersonId: p.proposalKind === 'new_person' ? (unique[0] ?? p.anchorPersonId) : p.anchorPersonId,
    };
  });
}

/** Override how a file should be added (`document` | `portrait` | `portrait_and_doc` | `multi_doc`). */
export function overrideProposalAdditionMode(
  proposals: FileUploadProposalItem[],
  id: string,
  additionMode: FileAdditionMode,
): FileUploadProposalItem[] {
  return proposals.map((p) => {
    if (p.id !== id) return p;
    const proposalKind: FileProposalKind =
      additionMode === 'portrait' || additionMode === 'portrait_and_doc'
        ? 'set_portrait'
        : additionMode === 'multi_doc'
          ? 'attach_multi'
          : 'attach_document';
    return { ...p, additionMode, proposalKind };
  });
}

/** Edit the suggested document title on a file-attachment proposal. */
export function overrideProposalDocTitle(
  proposals: FileUploadProposalItem[],
  id: string,
  docTitle: string,
): FileUploadProposalItem[] {
  return proposals.map((p) => (p.id === id ? { ...p, docTitle } : p));
}

/** Edit proposed relation or new person fields on a `new_person` proposal. */
export function overrideNewPersonProposal(
  proposals: FileUploadProposalItem[],
  id: string,
  patch: { relation?: RelativeKind; anchorPersonId?: string; firstName?: string; lastName?: string; sex?: Person['sex'] },
): FileUploadProposalItem[] {
  return proposals.map((p) => {
    if (p.id !== id) return p;
    return {
      ...p,
      ...(patch.relation ? { relation: patch.relation } : {}),
      ...(patch.anchorPersonId ? { anchorPersonId: patch.anchorPersonId, targetPersonIds: [patch.anchorPersonId] } : {}),
      newPerson: {
        ...(p.newPerson ?? {}),
        ...(patch.firstName !== undefined ? { firstName: patch.firstName } : {}),
        ...(patch.lastName !== undefined ? { lastName: patch.lastName } : {}),
        ...(patch.sex !== undefined ? { sex: patch.sex } : {}),
      },
    };
  });
}

/**
 * Pure, immutable application of ONLY explicitly accepted proposals onto `FamilyData`.
 * Never touches the tree when no proposals are accepted.
 */
export function applyAcceptedFileProposals(
  data: FamilyData,
  proposals: FileUploadProposalItem[],
  fileAssets: Record<string, { url: string; name: string; mimeType: string }>,
): {
  next: FamilyData;
  appliedIds: string[];
  createdPersonIds: string[];
  summary: string;
} {
  const accepted = proposals.filter((p) => p.decision === 'accepted');
  if (accepted.length === 0) {
    return { next: data, appliedIds: [], createdPersonIds: [], summary: '' };
  }

  let next = data;
  const appliedIds: string[] = [];
  const createdPersonIds: string[] = [];
  const summaryParts: string[] = [];

  for (const prop of accepted) {
    if (
      prop.proposalKind === 'attach_document' ||
      prop.proposalKind === 'set_portrait' ||
      prop.proposalKind === 'attach_multi'
    ) {
      const asset = fileAssets[prop.fileId];
      if (!asset?.url) continue;
      const targets = prop.targetPersonIds.filter((id) => Boolean(next.people[id]));
      if (targets.length === 0) continue;

      const mode: FileAdditionMode =
        prop.additionMode ??
        (prop.proposalKind === 'set_portrait'
          ? 'portrait'
          : prop.proposalKind === 'attach_multi'
            ? 'multi_doc'
            : 'document');

      const docTitle = prop.docTitle?.trim() || humanizeFileTitle(asset.name);
      const kind = docKind(asset.name, asset.mimeType);

      for (const pid of targets) {
        const current = next.people[pid];
        if (!current) continue;
        let updated: Person = { ...current };

        if (mode === 'portrait' || mode === 'portrait_and_doc') {
          updated = { ...updated, photo: asset.url };
        }
        if (mode === 'document' || mode === 'portrait_and_doc' || mode === 'multi_doc') {
          const existingDocs = updated.documents ?? [];
          if (!existingDocs.some((d) => d.url === asset.url)) {
            const newDoc: PersonDoc = toPersonDoc({
              url: asset.url,
              name: asset.name,
              kind,
              title: docTitle,
            });
            updated = { ...updated, documents: [...existingDocs, newDoc] };
          }
        }
        next = upsertPerson(next, updated);
      }

      appliedIds.push(prop.id);
      summaryParts.push(prop.title);
      continue;
    }

    if (prop.proposalKind === 'field_update') {
      const pid = prop.targetPersonIds[0];
      if (!pid || !next.people[pid] || !prop.field || prop.proposedValue === undefined) continue;

      if (prop.field === 'union.marriage.date' || prop.field === 'union.marriage.place') {
        const u = Object.values(next.unions).find((un) => un.partners.includes(pid));
        if (u) {
          const updatedUnion: Union = {
            ...u,
            marriage: {
              ...(u.marriage ?? {}),
              ...(prop.field === 'union.marriage.date'
                ? { date: String(prop.proposedValue) }
                : { place: String(prop.proposedValue) }),
            },
          };
          next = updateUnion(next, updatedUnion);
          appliedIds.push(prop.id);
          summaryParts.push(prop.title);
        }
        continue;
      }

      const syntheticFinding: Finding = {
        id: prop.id,
        personId: pid,
        type: 'field',
        field: prop.field,
        value: prop.proposedValue,
        confidence: confidenceBand(prop.confidenceScore),
      };
      next = applyFinding(next, syntheticFinding);
      appliedIds.push(prop.id);
      summaryParts.push(prop.title);
      continue;
    }

    if (prop.proposalKind === 'new_person') {
      const anchorId = prop.anchorPersonId ?? prop.targetPersonIds[0];
      if (!anchorId || !next.people[anchorId]) continue;
      const draft = prop.newPerson ?? {};
      const np: Person = {
        ...blankPerson(),
        firstName: draft.firstName?.trim() || 'Unknown',
        lastName: draft.lastName?.trim() || '',
        ...(draft.firstNameHe ? { firstNameHe: draft.firstNameHe } : {}),
        ...(draft.lastNameHe ? { lastNameHe: draft.lastNameHe } : {}),
        sex: draft.sex ?? 'U',
        deceased: draft.deceased ?? true,
        ...(draft.birth ? { birth: draft.birth } : {}),
        ...(draft.death ? { death: draft.death } : {}),
      };
      next = addRelative(next, anchorId, prop.relation ?? 'child', np);
      createdPersonIds.push(np.id);
      appliedIds.push(prop.id);
      summaryParts.push(prop.title);
    }
  }

  const summary =
    summaryParts.length <= 2
      ? `AI Upload: ${summaryParts.join(' · ')}`
      : `AI Upload: ${summaryParts[0]} (+${summaryParts.length - 1} more)`;

  return { next, appliedIds, createdPersonIds, summary };
}

/** Build a standard `Change` diff from accepted file proposals (for non-editor member suggestions). */
export function buildSuggestionChangeFromProposals(
  data: FamilyData,
  proposals: FileUploadProposalItem[],
  fileAssets: Record<string, { url: string; name: string; mimeType: string }>,
) {
  const result = applyAcceptedFileProposals(data, proposals, fileAssets);
  return {
    change: diffData(data, result.next),
    appliedIds: result.appliedIds,
    summary: result.summary,
  };
}
