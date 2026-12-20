import type { DecisionRecord, FamilyData, Finding, Person, PersonDoc, Union } from '../types';
import { makeZip, readZip, type ZipEntry } from './zip';

export const BACKUP_SCHEMA_VERSION = 1;

export interface BackupAssetEntry {
  path: string;
  personId: string;
  kind: 'photo' | 'doc';
  docId?: string;
  fileName: string;
  mimeType: string;
}

export interface BackupPersonRecord extends Person {
  gedcomXref: string;
  photoAssetPath?: string;
  documents?: (PersonDoc & { assetPath?: string })[];
}

export interface BackupUnionRecord extends Union {
  gedcomXref: string;
}

export interface BackupMetadata {
  version: number;
  exportedAt: string;
  treeName: string;
  gedcomFile: string;
  people: Record<string, BackupPersonRecord>;
  unions: Record<string, BackupUnionRecord>;
  findings: Finding[];
  decisions: Record<string, DecisionRecord>;
  assets: BackupAssetEntry[];
}

export interface BackupBuildInput {
  data: FamilyData;
  treeName?: string;
  findings?: Finding[];
  decisions?: Record<string, DecisionRecord>;
  /** Custom asset fetcher (defaults to browser fetch; injectable for unit tests). */
  fetchAsset?: (url: string) => Promise<{ bytes: Uint8Array; mimeType: string } | null>;
}

export interface BackupBuildResult {
  blob: Blob;
  bytes: Uint8Array;
  fileName: string;
  stats: { people: number; unions: number; photos: number; docs: number; failedAssets: number };
}

export interface BackupPreviewAsset extends BackupAssetEntry {
  bytes: Uint8Array;
}

export interface BackupPreview {
  valid: boolean;
  errors: string[];
  warnings: string[];
  treeName: string;
  exportedAt: string;
  peopleCount: number;
  unionsCount: number;
  photosCount: number;
  docsCount: number;
  findingsCount: number;
  data: FamilyData;
  findings: Finding[];
  decisions: Record<string, DecisionRecord>;
  assets: BackupPreviewAsset[];
}

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8');

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

function toGedcomDate(iso?: string, qualifier?: 'about' | 'before' | 'after'): string | null {
  if (!iso) return null;
  const m = iso.match(/^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/);
  if (!m) return iso;
  const [, y, mo, d] = m;
  const monthName = mo ? MONTHS[Number(mo) - 1] : undefined;
  const base = d && monthName ? `${Number(d)} ${monthName} ${y}` : monthName ? `${monthName} ${y}` : y;
  if (qualifier === 'about') return `ABT ${base}`;
  if (qualifier === 'before') return `BEF ${base}`;
  if (qualifier === 'after') return `AFT ${base}`;
  return base;
}

function safeSegment(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, '_') || 'id';
}

function gedcomXref(prefix: 'I' | 'F', id: string): string {
  return `@${prefix}_${safeSegment(id)}@`;
}

function extFrom(urlOrName: string, mimeType: string): string {
  const m = urlOrName.split('?')[0].match(/\.([a-z0-9]{1,5})$/i);
  if (m && !urlOrName.startsWith('data:')) return m[1].toLowerCase();
  const map: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'application/pdf': 'pdf',
    'text/plain': 'txt',
  };
  return map[mimeType] ?? 'bin';
}

function gedcomMultiline(level: number, tag: string, text: string): string[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  return lines.map((line, i) => `${i === 0 ? level : level + 1} ${i === 0 ? tag : 'CONT'} ${line}`);
}

/** Generate standard GEDCOM 5.5.1 with immutable unique IDs (@I_<id>@ and _UID) for every person and union. */
export function buildBackupGedcom(
  data: FamilyData,
  assetPathsByPerson: Map<string, BackupAssetEntry[]> = new Map(),
): string {
  const out: string[] = [
    '0 HEAD',
    '1 SOUR MY_FAMILY_TREE',
    '2 VERS 1.0',
    '1 GEDC',
    '2 VERS 5.5.1',
    '2 FORM LINEAGE-LINKED',
    '1 CHAR UTF-8',
  ];

  // Build parent/own union lookups for FAMC / FAMS links
  const famc = new Map<string, string>();
  const fams = new Map<string, string[]>();
  for (const u of Object.values(data.unions)) {
    const ux = gedcomXref('F', u.id);
    for (const c of u.children) famc.set(c, ux);
    for (const p of u.partners) {
      const list = fams.get(p) ?? [];
      list.push(ux);
      fams.set(p, list);
    }
  }

  for (const p of Object.values(data.people)) {
    const px = gedcomXref('I', p.id);
    const given = [p.firstName, p.middleName].filter(Boolean).join(' ');
    out.push(`0 ${px} INDI`);
    out.push(`1 _UID ${p.id}`);
    out.push(`1 NAME ${given} /${p.lastName || ''}/`);
    if (p.nickname) out.push(`2 NICK ${p.nickname}`);
    if (p.marriedName) out.push(`2 _MARNM ${p.marriedName}`);
    if (p.sex === 'M' || p.sex === 'F') out.push(`1 SEX ${p.sex}`);

    if (p.birth?.date || p.birth?.place) {
      out.push('1 BIRT');
      const d = toGedcomDate(p.birth.date, p.birth.qualifier);
      if (d) out.push(`2 DATE ${d}`);
      if (p.birth.place) out.push(`2 PLAC ${p.birth.place}`);
    }
    if (p.deceased || p.death?.date || p.death?.place || p.death?.cause) {
      out.push(p.death?.date || p.death?.place || p.death?.cause ? '1 DEAT' : '1 DEAT Y');
      const d = toGedcomDate(p.death?.date, p.death?.qualifier);
      if (d) out.push(`2 DATE ${d}`);
      if (p.death?.place) out.push(`2 PLAC ${p.death.place}`);
      if (p.death?.cause) out.push(`2 CAUS ${p.death.cause}`);
    }
    if (p.burial?.date || p.burial?.place) {
      out.push('1 BURI');
      const d = toGedcomDate(p.burial.date, p.burial.qualifier);
      if (d) out.push(`2 DATE ${d}`);
      if (p.burial.place) out.push(`2 PLAC ${p.burial.place}`);
    }
    if (p.bio) out.push(...gedcomMultiline(1, 'NOTE', p.bio));

    const personAssets = assetPathsByPerson.get(p.id) ?? [];
    for (const a of personAssets) {
      out.push('1 OBJE');
      out.push(`2 FILE ${a.path}`);
      out.push(`2 TITL ${a.fileName}`);
    }

    const parentFam = famc.get(p.id);
    if (parentFam) out.push(`1 FAMC ${parentFam}`);
    for (const f of fams.get(p.id) ?? []) out.push(`1 FAMS ${f}`);
  }

  for (const u of Object.values(data.unions)) {
    const ux = gedcomXref('F', u.id);
    out.push(`0 ${ux} FAM`);
    out.push(`1 _UID ${u.id}`);
    const [p1, p2] = u.partners;
    if (p1 && data.people[p1]) out.push(`1 ${data.people[p1].sex === 'F' ? 'WIFE' : 'HUSB'} ${gedcomXref('I', p1)}`);
    if (p2 && data.people[p2]) out.push(`1 ${data.people[p2].sex === 'M' ? 'HUSB' : 'WIFE'} ${gedcomXref('I', p2)}`);
    for (const c of u.children) {
      if (data.people[c]) out.push(`1 CHIL ${gedcomXref('I', c)}`);
    }
    if (u.marriage?.date || u.marriage?.place) {
      out.push('1 MARR');
      const d = toGedcomDate(u.marriage.date, u.marriage.qualifier);
      if (d) out.push(`2 DATE ${d}`);
      if (u.marriage.place) out.push(`2 PLAC ${u.marriage.place}`);
    }
    if (u.divorced || u.divorce?.date || u.divorce?.place) {
      out.push(u.divorce?.date || u.divorce?.place ? '1 DIV' : '1 DIV Y');
      const d = toGedcomDate(u.divorce?.date, u.divorce?.qualifier);
      if (d) out.push(`2 DATE ${d}`);
      if (u.divorce?.place) out.push(`2 PLAC ${u.divorce.place}`);
    }
  }

  out.push('0 TRLR');
  return out.join('\r\n') + '\r\n';
}

async function defaultFetchAsset(url: string): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    return { bytes: buf, mimeType: res.headers.get('content-type') || 'application/octet-stream' };
  } catch {
    return null;
  }
}

/** Build a complete, self-contained Backup ZIP (tree.ged + metadata.json + all media keyed by unique person_id). */
export async function buildFullBackupZip(
  input: BackupBuildInput,
  onProgress?: (done: number, total: number) => void,
): Promise<BackupBuildResult> {
  const { data, treeName = 'Family Tree', findings = [], decisions = {} } = input;
  const fetchAsset = input.fetchAsset ?? defaultFetchAsset;

  const entries: ZipEntry[] = [];
  const assets: BackupAssetEntry[] = [];
  const assetsByPerson = new Map<string, BackupAssetEntry[]>();
  const peopleMeta: Record<string, BackupPersonRecord> = {};
  const unionsMeta: Record<string, BackupUnionRecord> = {};

  const jobs: { personId: string; kind: 'photo' | 'doc'; url: string; fileName: string; docId?: string }[] = [];
  for (const p of Object.values(data.people)) {
    if (p.photo) jobs.push({ personId: p.id, kind: 'photo', url: p.photo, fileName: 'portrait.jpg' });
    for (const d of p.documents ?? []) {
      if (d.url) jobs.push({ personId: p.id, kind: 'doc', url: d.url, fileName: d.name || `${d.id}.bin`, docId: d.id });
    }
  }

  let done = 0;
  let failedAssets = 0;
  const assetPathLookup = new Map<string, string>(); // key: `${personId}:photo` or `${personId}:doc:${docId}`

  for (const job of jobs) {
    const fetched = await fetchAsset(job.url);
    done++;
    onProgress?.(done, jobs.length);
    if (!fetched) {
      failedAssets++;
      continue;
    }
    const ext = extFrom(job.fileName || job.url, fetched.mimeType);
    const archivePath =
      job.kind === 'photo'
        ? `media/photos/${safeSegment(job.personId)}/portrait.${ext}`
        : `media/docs/${safeSegment(job.personId)}/${safeSegment(job.docId ?? 'doc')}.${ext}`;

    entries.push({ name: archivePath, data: fetched.bytes });
    const entry: BackupAssetEntry = {
      path: archivePath,
      personId: job.personId,
      kind: job.kind,
      docId: job.docId,
      fileName: job.fileName,
      mimeType: fetched.mimeType,
    };
    assets.push(entry);
    const list = assetsByPerson.get(job.personId) ?? [];
    list.push(entry);
    assetsByPerson.set(job.personId, list);
    assetPathLookup.set(job.kind === 'photo' ? `${job.personId}:photo` : `${job.personId}:doc:${job.docId}`, archivePath);
  }

  for (const p of Object.values(data.people)) {
    peopleMeta[p.id] = {
      ...p,
      gedcomXref: gedcomXref('I', p.id),
      photoAssetPath: assetPathLookup.get(`${p.id}:photo`),
      documents: p.documents?.map((d) => ({
        ...d,
        assetPath: assetPathLookup.get(`${p.id}:doc:${d.id}`),
      })),
    };
  }

  for (const u of Object.values(data.unions)) {
    unionsMeta[u.id] = { ...u, gedcomXref: gedcomXref('F', u.id) };
  }

  const gedcom = buildBackupGedcom(data, assetsByPerson);
  const metadata: BackupMetadata = {
    version: BACKUP_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    treeName,
    gedcomFile: 'tree.ged',
    people: peopleMeta,
    unions: unionsMeta,
    findings,
    decisions,
    assets,
  };

  entries.unshift(
    { name: 'tree.ged', data: enc.encode(gedcom) },
    { name: 'metadata.json', data: enc.encode(JSON.stringify(metadata, null, 2)) },
  );

  const blob = makeZip(entries);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const dateStamp = new Date().toISOString().slice(0, 10);
  const fileName = `family-tree-backup-${dateStamp}.zip`;

  return {
    blob,
    bytes,
    fileName,
    stats: {
      people: Object.keys(data.people).length,
      unions: Object.keys(data.unions).length,
      photos: assets.filter((a) => a.kind === 'photo').length,
      docs: assets.filter((a) => a.kind === 'doc').length,
      failedAssets,
    },
  };
}

/** Validate a Backup ZIP and produce a pre-import summary + asset list strictly keyed by unique person_id. */
export async function inspectBackupZip(zipBytes: Uint8Array): Promise<BackupPreview> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const empty: BackupPreview = {
    valid: false,
    errors,
    warnings,
    treeName: '',
    exportedAt: '',
    peopleCount: 0,
    unionsCount: 0,
    photosCount: 0,
    docsCount: 0,
    findingsCount: 0,
    data: { people: {}, unions: {} },
    findings: [],
    decisions: {},
    assets: [],
  };

  let files: Map<string, Uint8Array>;
  try {
    files = await readZip(zipBytes);
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
    return empty;
  }

  const metaBytes = files.get('metadata.json');
  if (!metaBytes) {
    errors.push('Archive is missing metadata.json');
    return empty;
  }

  let meta: BackupMetadata;
  try {
    meta = JSON.parse(dec.decode(metaBytes)) as BackupMetadata;
  } catch {
    errors.push('metadata.json is not valid JSON');
    return empty;
  }

  if (meta.version !== BACKUP_SCHEMA_VERSION) {
    errors.push(`Unsupported backup version: ${String(meta.version)}`);
    return empty;
  }

  const gedBytes = files.get(meta.gedcomFile || 'tree.ged');
  if (!gedBytes) {
    warnings.push('GEDCOM file (tree.ged) is missing from archive; restoring from metadata.json.');
  } else {
    const gedText = dec.decode(gedBytes);
    if (!gedText.includes('0 HEAD') || !gedText.includes('0 TRLR')) {
      warnings.push('GEDCOM file is missing standard HEAD/TRLR markers.');
    }
  }

  const people: Record<string, Person> = {};
  for (const [id, p] of Object.entries(meta.people ?? {})) {
    const { gedcomXref: _x, photoAssetPath: _pp, documents, ...rest } = p;
    people[id] = {
      ...rest,
      id,
      documents: documents?.map(({ assetPath: _ap, ...doc }) => doc),
    };
  }

  const unions: Record<string, Union> = {};
  for (const [id, u] of Object.entries(meta.unions ?? {})) {
    const { gedcomXref: _x, ...rest } = u;
    unions[id] = { ...rest, id };
  }

  const previewAssets: BackupPreviewAsset[] = [];
  for (const a of meta.assets ?? []) {
    if (!people[a.personId]) {
      warnings.push(`Asset ${a.path} references unknown person_id "${a.personId}" and will be skipped.`);
      continue;
    }
    const bytes = files.get(a.path);
    if (!bytes) {
      warnings.push(`Asset ${a.path} is listed in metadata.json but missing from the ZIP.`);
      continue;
    }
    previewAssets.push({ ...a, bytes });
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    treeName: meta.treeName || 'Family Tree',
    exportedAt: meta.exportedAt || '',
    peopleCount: Object.keys(people).length,
    unionsCount: Object.keys(unions).length,
    photosCount: previewAssets.filter((a) => a.kind === 'photo').length,
    docsCount: previewAssets.filter((a) => a.kind === 'doc').length,
    findingsCount: (meta.findings ?? []).length,
    data: { people, unions },
    findings: meta.findings ?? [],
    decisions: meta.decisions ?? {},
    assets: previewAssets,
  };
}

/**
 * Restore a validated BackupPreview into the active tree, uploading every asset to Storage
 * and re-linking strictly by unique `personId` (and `docId` for documents) — never by name.
 */
export async function restoreBackupPreview(
  preview: BackupPreview,
  deps: {
    uploadPhoto: (personId: string, blob: Blob) => Promise<string>;
    uploadFile: (personId: string, blob: Blob, fileName: string) => Promise<string>;
    onProgress?: (done: number, total: number) => void;
  },
): Promise<FamilyData> {
  if (!preview.valid) throw new Error(preview.errors.join('; ') || 'Invalid backup');

  const people: Record<string, Person> = structuredClone(preview.data.people);
  const unions: Record<string, Union> = structuredClone(preview.data.unions);

  let done = 0;
  for (const asset of preview.assets) {
    const person = people[asset.personId];
    if (!person) continue;
    const blob = new Blob([new Uint8Array(asset.bytes)], { type: asset.mimeType || 'application/octet-stream' });

    if (asset.kind === 'photo') {
      person.photo = await deps.uploadPhoto(asset.personId, blob);
    } else if (asset.kind === 'doc') {
      const uploadedUrl = await deps.uploadFile(asset.personId, blob, asset.fileName);
      const docs = person.documents ?? [];
      const match = asset.docId ? docs.find((d) => d.id === asset.docId) : undefined;
      if (match) {
        match.url = uploadedUrl;
      } else {
        docs.push({
          id: asset.docId ?? crypto.randomUUID(),
          url: uploadedUrl,
          name: asset.fileName,
          kind: asset.mimeType === 'application/pdf' ? 'pdf' : asset.mimeType.startsWith('image/') ? 'image' : 'file',
        });
        person.documents = docs;
      }
    }

    done++;
    deps.onProgress?.(done, preview.assets.length);
  }

  return { people, unions };
}
