/**
 * Cross-tree graph merging & local-mode demo helpers (Issue #28).
 *
 * Merges mutually-consented linked remote deceased branches onto the shared
 * ancestor in the active tree so `FamilyGraph`, `RelationFinder`, and `TreeView`
 * seamlessly render cross-tree branches and gold relationship chain highlights
 * ("You -> Shared ancestor -> Connected relative").
 *
 * IRON PRIVACY GUARDRAIL:
 * Living individuals from remote trees are strictly stripped (defense in depth).
 */

import type { FamilyData, Person, Union } from '../types';
import type { LinkedTreeBranch, TreeConnectionEntry } from './supabase';

export interface ConnectedPersonMeta {
  connectionId: string;
  treeId: string;
  treeName: string;
  remotePersonId: string;
  sharedAncestorId: string;
}

export interface MergedTreeResult {
  data: FamilyData;
  /** Map of merged person ID -> remote tree metadata (only for nodes from linked trees). */
  connectedMeta: Record<string, ConnectedPersonMeta>;
  /** Set of local person IDs that serve as a linked bridge to another family tree. */
  bridgePersonIds: Set<string>;
}

/** Prefixed ID for a remote deceased person merged from a linked tree. */
export function remoteNodeId(connectionId: string, remotePersonId: string): string {
  return `conn:${connectionId}:${remotePersonId}`;
}

/** Prefixed ID for a remote union merged from a linked tree. */
export function remoteUnionId(connectionId: string, unionId: string): string {
  return `connu:${connectionId}:${unionId}`;
}

/** Returns true if a person ID belongs to a merged remote connected tree. */
export function isConnectedPersonId(personId: string | undefined): boolean {
  return Boolean(personId && personId.startsWith('conn:'));
}

/**
 * Merges linked remote deceased branches onto the active tree's `FamilyData`.
 * Never mutates `localData`. Living individuals from remote branches are strictly ignored.
 */
export function mergeLinkedBranches(
  localData: FamilyData,
  branches: LinkedTreeBranch[],
): MergedTreeResult {
  const connectedMeta: Record<string, ConnectedPersonMeta> = {};
  const bridgePersonIds = new Set<string>();

  if (!branches.length) {
    return { data: localData, connectedMeta, bridgePersonIds };
  }

  const people: Record<string, Person> = { ...localData.people };
  const unions: Record<string, Union> = { ...localData.unions };

  for (const branch of branches) {
    const localAnchor = localData.people[branch.local_person_id];
    // Strict deceased-only bridge check
    if (!localAnchor || localAnchor.deceased !== true) continue;

    bridgePersonIds.add(branch.local_person_id);

    // Map remote IDs -> merged IDs (the shared ancestor maps directly onto local_person_id)
    const idMap = new Map<string, string>();
    idMap.set(branch.remote_person_id, branch.local_person_id);

    for (const [rid, rawPerson] of Object.entries(branch.people ?? {})) {
      if (rid === branch.remote_person_id) continue;
      // Defense-in-depth: strictly skip any non-deceased remote individual
      if (!rawPerson || rawPerson.deceased !== true) continue;

      const mergedId = remoteNodeId(branch.connection_id, rid);
      idMap.set(rid, mergedId);

      // Strip any fromSource documents just in case
      const safeDocs = rawPerson.documents?.filter((d) => !d.fromSource);
      people[mergedId] = {
        ...rawPerson,
        id: mergedId,
        deceased: true,
        documents: safeDocs,
      };
      connectedMeta[mergedId] = {
        connectionId: branch.connection_id,
        treeId: branch.remote_tree_id,
        treeName: branch.remote_tree_name,
        remotePersonId: rid,
        sharedAncestorId: branch.local_person_id,
      };
    }

    for (const [uid, rawUnion] of Object.entries(branch.unions ?? {})) {
      if (!rawUnion) continue;
      const partners = (rawUnion.partners ?? [])
        .map((pid) => idMap.get(pid))
        .filter((pid): pid is string => Boolean(pid));
      const children = (rawUnion.children ?? [])
        .map((cid) => idMap.get(cid))
        .filter((cid): cid is string => Boolean(cid));

      // Keep union only if it connects at least 2 mapped deceased nodes (or 1 partner + 1 child)
      const total = partners.length + children.length;
      if (total < 2) continue;

      // Avoid creating a duplicate union if it only references local nodes
      const hasRemote = partners.some(isConnectedPersonId) || children.some(isConnectedPersonId);
      if (!hasRemote) continue;

      const mergedUnionId = remoteUnionId(branch.connection_id, uid);
      unions[mergedUnionId] = {
        ...rawUnion,
        id: mergedUnionId,
        partners,
        children,
      };
    }
  }

  return {
    data: { people, unions },
    connectedMeta,
    bridgePersonIds,
  };
}

/**
 * Builds a synthetic demo cross-tree connection (strictly deceased ancestors)
 * for local/sample mode so users can explore the review & mutual-consent linking flow.
 */
export function buildLocalDemoConnection(data: FamilyData): {
  connection: TreeConnectionEntry;
  branch: LinkedTreeBranch;
} | null {
  const deceased = Object.values(data.people).filter((p) => p.deceased === true);
  if (deceased.length === 0) return null;

  // Pick the oldest deceased ancestor with a birth date, or first deceased person
  const anchor =
    deceased
      .slice()
      .sort((a, b) => (a.birth?.date ?? '9999').localeCompare(b.birth?.date ?? '9999'))[0];

  const connId = 'demo-conn-1';
  const remoteTreeId = '00000000-0000-0000-0000-000000000099';
  const remoteTreeName = 'Branch Family Archive (Demo)';
  const remoteAnchorId = 'demo_r_anchor';
  const remoteSiblingId = 'demo_r_sib';
  const remoteNephewId = 'demo_r_nephew';
  const remoteParentId = 'demo_r_parent';

  const anchorYear = Number((anchor.birth?.date ?? '').slice(0, 4)) || 1890;
  const surname = anchor.lastName || 'Levi';

  const remotePeople: Record<string, Person> = {
    [remoteAnchorId]: {
      id: remoteAnchorId,
      firstName: anchor.firstName,
      lastName: surname,
      firstNameHe: anchor.firstNameHe,
      lastNameHe: anchor.lastNameHe,
      sex: anchor.sex,
      deceased: true,
      birth: anchor.birth,
      death: anchor.death,
    },
    [remoteParentId]: {
      id: remoteParentId,
      firstName: 'Yitzhak',
      lastName: surname,
      firstNameHe: 'יצחק',
      lastNameHe: anchor.lastNameHe,
      sex: 'M',
      deceased: true,
      birth: { date: String(anchorYear - 28), place: anchor.birth?.place || 'Safed' },
      death: { date: String(anchorYear + 42) },
    },
    [remoteSiblingId]: {
      id: remoteSiblingId,
      firstName: 'Miriam',
      lastName: surname,
      firstNameHe: 'מרים',
      lastNameHe: anchor.lastNameHe,
      sex: 'F',
      deceased: true,
      birth: { date: String(anchorYear + 3), place: anchor.birth?.place || 'Safed' },
      death: { date: String(anchorYear + 74) },
    },
    [remoteNephewId]: {
      id: remoteNephewId,
      firstName: 'Avraham',
      lastName: surname,
      firstNameHe: 'אברהם',
      lastNameHe: anchor.lastNameHe,
      sex: 'M',
      deceased: true,
      birth: { date: String(anchorYear + 29) },
      death: { date: String(anchorYear + 98) },
    },
  };

  const remoteUnions: Record<string, Union> = {
    demo_u1: {
      id: 'demo_u1',
      partners: [remoteParentId],
      children: [remoteAnchorId, remoteSiblingId],
      kind: 'married',
    },
    demo_u2: {
      id: 'demo_u2',
      partners: [remoteSiblingId],
      children: [remoteNephewId],
      kind: 'married',
    },
  };

  const connection: TreeConnectionEntry = {
    id: connId,
    status: 'target_approved',
    match_score: 87,
    match_details: {
      reasons: [
        { kind: 'match', attribute: 'name', detail: `Given name matches (${anchor.firstName})`, weight: 25 },
        { kind: 'match', attribute: 'name', detail: `Surname matches phonetically (${surname})`, weight: 25 },
        ...(anchor.birth?.date
          ? [{ kind: 'match' as const, attribute: 'birthDate' as const, detail: `Same birth year (${anchor.birth.date.slice(0, 4)})`, weight: 18 }]
          : []),
        ...(anchor.birth?.place
          ? [{ kind: 'match' as const, attribute: 'place' as const, detail: `Shared location (${anchor.birth.place})`, weight: 10 }]
          : []),
        { kind: 'difference', attribute: 'deathDate', detail: 'Death year recorded only in one tree', weight: 0 },
      ],
    },
    ai_verified: true,
    ai_verdict: { same_person: true, confidence: 87, reason: 'Strong name, script, and date alignment across deceased records.' },
    my_side: 'source',
    my_tree_id: 'local',
    my_tree_name: 'My Family Tree',
    other_tree_id: remoteTreeId,
    other_tree_name: remoteTreeName,
    my_person_id: anchor.id,
    other_person_id: remoteAnchorId,
    my_person: {
      id: anchor.id,
      firstName: anchor.firstName,
      lastName: anchor.lastName,
      firstNameHe: anchor.firstNameHe ?? null,
      lastNameHe: anchor.lastNameHe ?? null,
      marriedName: anchor.marriedName ?? null,
      marriedNameHe: anchor.marriedNameHe ?? null,
      nativeLang: anchor.nativeLang ?? null,
      sex: anchor.sex,
      birthDate: anchor.birth?.date ?? null,
      birthPlace: anchor.birth?.place ?? null,
      deathDate: anchor.death?.date ?? null,
      deathPlace: anchor.death?.place ?? null,
      spouses: [],
      children: [],
      parents: [],
    },
    other_person: {
      id: remoteAnchorId,
      firstName: anchor.firstName,
      lastName: surname,
      firstNameHe: anchor.firstNameHe ?? null,
      lastNameHe: anchor.lastNameHe ?? null,
      marriedName: null,
      marriedNameHe: null,
      nativeLang: anchor.nativeLang ?? null,
      sex: anchor.sex,
      birthDate: anchor.birth?.date ?? String(anchorYear),
      birthPlace: anchor.birth?.place ?? 'Safed',
      deathDate: anchor.death?.date ?? null,
      deathPlace: anchor.death?.place ?? null,
      spouses: [],
      children: [],
      parents: [`Yitzhak ${surname}`],
    },
    my_approved: false,
    other_approved: true,
    linked_at: null,
    disconnected_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const branch: LinkedTreeBranch = {
    connection_id: connId,
    local_person_id: anchor.id,
    remote_tree_id: remoteTreeId,
    remote_tree_name: remoteTreeName,
    remote_person_id: remoteAnchorId,
    people: remotePeople,
    unions: remoteUnions,
  };

  return { connection, branch };
}
