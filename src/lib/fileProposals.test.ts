import { describe, expect, it } from 'vitest';
import type { FamilyData } from '../types';
import {
  analyzeFileLocally,
  applyAcceptedFileProposals,
  buildPrivacyFilteredTreeSummary,
  buildSuggestionChangeFromProposals,
  confidenceBand,
  describeCurrentFieldValue,
  matchCluesToPeople,
  overrideNewPersonProposal,
  overrideProposalAdditionMode,
  overrideProposalDocTitle,
  overrideProposalTargets,
  setProposalDecision,
  type FileUploadProposalItem,
} from './fileProposals';

const SYNTHETIC_DATA: FamilyData = {
  people: {
    p1: {
      id: 'p1',
      firstName: 'Mateo',
      lastName: 'Rivera',
      firstNameHe: 'מתאו',
      lastNameHe: 'ריברה',
      sex: 'M',
      deceased: true,
      birth: { date: '1898-04-12', place: 'Lisbon, Portugal' },
      death: { date: '1974-09-03', place: 'Buenos Aires, Argentina' },
      bio: 'Cartographer who moved to South America in 1923.',
    },
    p2: {
      id: 'p2',
      firstName: 'Elena',
      lastName: 'Morales',
      sex: 'F',
      deceased: true,
      birth: { date: '1902', place: 'Seville, Spain' },
      death: { date: '1981', place: 'Buenos Aires, Argentina' },
    },
    p3: {
      id: 'p3',
      firstName: 'Clara',
      lastName: 'Rivera',
      sex: 'F',
      deceased: false,
      birth: { date: '1988-06-15', place: 'Private City' },
      bio: 'Living relative private biography that must never be exposed.',
      photo: 'https://example.invalid/living.jpg',
      documents: [{ id: 'd-live', url: 'https://example.invalid/id.pdf', name: 'id.pdf', kind: 'pdf' }],
      facts: [{ label: 'Note', value: 'Private detail' }],
    },
  },
  unions: {
    u1: {
      id: 'u1',
      partners: ['p1', 'p2'],
      children: ['p3'],
      kind: 'married',
      marriage: { date: '1926', place: 'Buenos Aires, Argentina' },
    },
  },
};

describe('fileProposals — privacy, matching, diffs & decision state', () => {
  it('maps confidence scores to high / medium / low bands', () => {
    expect(confidenceBand(94)).toBe('high');
    expect(confidenceBand(80)).toBe('high');
    expect(confidenceBand(79)).toBe('medium');
    expect(confidenceBand(55)).toBe('medium');
    expect(confidenceBand(54)).toBe('low');
  });

  it('strictly strips sensitive details of living individuals from AI tree context', () => {
    const summary = buildPrivacyFilteredTreeSummary(SYNTHETIC_DATA, 'p2');
    // Focus person p2 and immediate relatives come first
    expect(summary[0].id).toBe('p1');
    const living = summary.find((p) => p.id === 'p3');
    expect(living).toBeDefined();
    expect(living?.living).toBe(true);
    expect(living?.name).toBe('Clara Rivera');
    expect(living?.birth).toBeUndefined();
    expect(living?.death).toBeUndefined();
    expect(living?.hasPhoto).toBeUndefined();

    const deceased = summary.find((p) => p.id === 'p1');
    expect(deceased?.living).toBe(false);
    expect(deceased?.birth?.date).toBe('1898-04-12');
    expect(deceased?.nativeName).toBe('מתאו ריברה');
  });

  it('matches multi-script names, dates, places, and branch focus accurately', () => {
    const matches = matchCluesToPeople(
      {
        documentType: 'marriage_certificate',
        summary: 'Marriage of Mateo Rivera and Elena Morales in Buenos Aires',
        ocrExcerpt: 'On 15 June 1926, מתאו ריברה (born 1898) married Elena Morales.',
        names: ['Mateo Rivera', 'Elena Morales'],
        dates: ['1926-06-15', '1898'],
        places: ['Buenos Aires'],
        relationships: ['Spouses'],
      },
      SYNTHETIC_DATA,
      'p1',
    );
    expect(matches.length).toBeGreaterThanOrEqual(2);
    expect(matches[0].personId).toBe('p1');
    expect(matches[0].score).toBeGreaterThanOrEqual(80);
    expect(matches.some((m) => m.personId === 'p2')).toBe(true);
  });

  it('drafts multi-person marriage proposals and optional marriage-date diff locally', () => {
    const { clues, proposals } = analyzeFileLocally(
      {
        id: 'file-1',
        fileName: 'rivera_morales_marriage_1926-06-15.pdf',
        mimeType: 'application/pdf',
      },
      SYNTHETIC_DATA,
      { contextNote: 'Mateo Rivera and Elena Morales marriage certificate from 1926-06-15' },
    );

    expect(clues.documentType).toBe('marriage_certificate');
    expect(proposals.length).toBeGreaterThanOrEqual(2);
    const attach = proposals.find((p) => p.proposalKind === 'attach_multi' || p.proposalKind === 'attach_document');
    expect(attach?.decision).toBe('pending');
    expect(attach?.targetPersonIds).toContain('p1');
    expect(attach?.targetPersonIds).toContain('p2');

    const dateDiff = proposals.find((p) => p.proposalKind === 'field_update' && p.field === 'union.marriage.date');
    expect(dateDiff?.currentValue).toBe('1926');
    expect(dateDiff?.proposedValue).toBe('1926-06-15');
  });

  it('handles decision state transitions and user overrides cleanly', () => {
    const initial: FileUploadProposalItem[] = [
      {
        id: 'fp-1',
        fileId: 'f1',
        proposalKind: 'attach_document',
        targetPersonIds: ['p1'],
        confidenceScore: 88,
        title: 'Attach record',
        reasoning: 'Name matches',
        decision: 'pending',
        additionMode: 'document',
        docTitle: 'Original Title',
      },
    ];

    let list = setProposalDecision(initial, 'fp-1', 'accepted');
    expect(list[0].decision).toBe('accepted');
    // Toggling accepted again returns to pending
    list = setProposalDecision(list, 'fp-1', 'accepted');
    expect(list[0].decision).toBe('pending');

    list = setProposalDecision(list, 'fp-1', 'skipped');
    expect(list[0].decision).toBe('skipped');

    list = overrideProposalTargets(list, 'fp-1', ['p1', 'p2']);
    expect(list[0].targetPersonIds).toEqual(['p1', 'p2']);

    list = overrideProposalAdditionMode(list, 'fp-1', 'portrait_and_doc');
    expect(list[0].additionMode).toBe('portrait_and_doc');
    expect(list[0].proposalKind).toBe('set_portrait');

    list = overrideProposalDocTitle(list, 'fp-1', 'Studio Portrait 1924');
    expect(list[0].docTitle).toBe('Studio Portrait 1924');

    const newPersonList = overrideNewPersonProposal(
      [
        {
          id: 'fp-2',
          fileId: 'f1',
          proposalKind: 'new_person',
          targetPersonIds: ['p2'],
          anchorPersonId: 'p2',
          relation: 'parent',
          confidenceScore: 76,
          title: 'Create father',
          reasoning: 'Listed as bride father',
          decision: 'pending',
          newPerson: { firstName: 'Joaquin', lastName: 'Morales', sex: 'M', deceased: true },
        },
      ],
      'fp-2',
      { firstName: 'Joaquin Antonio', relation: 'sibling' },
    );
    expect(newPersonList[0].newPerson?.firstName).toBe('Joaquin Antonio');
    expect(newPersonList[0].relation).toBe('sibling');
  });

  it('never modifies tree data when no proposals are accepted (propose-only guarantee)', () => {
    const proposals: FileUploadProposalItem[] = [
      {
        id: 'fp-1',
        fileId: 'f1',
        proposalKind: 'set_portrait',
        targetPersonIds: ['p1'],
        confidenceScore: 92,
        title: 'Set portrait',
        reasoning: 'Caption matches',
        decision: 'pending',
        additionMode: 'portrait_and_doc',
        docTitle: 'Portrait 1924',
      },
    ];

    const res = applyAcceptedFileProposals(SYNTHETIC_DATA, proposals, {
      f1: { url: 'https://example.invalid/portrait.jpg', name: 'portrait.jpg', mimeType: 'image/jpeg' },
    });
    expect(res.appliedIds).toEqual([]);
    expect(res.next).toBe(SYNTHETIC_DATA);
  });

  it('applies accepted attachment, field diff, and new relative proposals and generates valid member suggestion diffs', () => {
    const proposals: FileUploadProposalItem[] = [
      {
        id: 'fp-1',
        fileId: 'f1',
        proposalKind: 'set_portrait',
        targetPersonIds: ['p1'],
        confidenceScore: 92,
        title: 'Set portrait',
        reasoning: 'Caption matches',
        decision: 'accepted',
        additionMode: 'portrait_and_doc',
        docTitle: 'Mateo Portrait (1924)',
      },
      {
        id: 'fp-2',
        fileId: 'f1',
        proposalKind: 'field_update',
        targetPersonIds: ['p1'],
        confidenceScore: 85,
        title: 'Enrich marriage place',
        reasoning: 'Civil registry header',
        decision: 'accepted',
        field: 'union.marriage.place',
        currentValue: describeCurrentFieldValue(SYNTHETIC_DATA, 'p1', 'union.marriage.place'),
        proposedValue: 'Registro Civil Sec. 4, Buenos Aires, Argentina',
      },
      {
        id: 'fp-3',
        fileId: 'f1',
        proposalKind: 'new_person',
        targetPersonIds: ['p2'],
        anchorPersonId: 'p2',
        relation: 'parent',
        confidenceScore: 76,
        title: 'Add Joaquin Morales',
        reasoning: 'Named as bride father',
        decision: 'accepted',
        newPerson: { firstName: 'Joaquin', lastName: 'Morales', sex: 'M', deceased: true },
      },
      {
        id: 'fp-4',
        fileId: 'f1',
        proposalKind: 'field_update',
        targetPersonIds: ['p1'],
        confidenceScore: 60,
        title: 'Skipped note',
        reasoning: 'User skipped',
        decision: 'skipped',
        field: 'bio',
        proposedValue: 'Should not apply',
      },
    ];

    const assets = {
      f1: { url: 'https://example.invalid/trees/t1/p1/portrait.jpg', name: 'portrait.jpg', mimeType: 'image/jpeg' },
    };

    const applied = applyAcceptedFileProposals(SYNTHETIC_DATA, proposals, assets);
    expect(applied.appliedIds).toEqual(['fp-1', 'fp-2', 'fp-3']);
    expect(applied.createdPersonIds.length).toBe(1);
    expect(applied.next.people.p1.photo).toBe(assets.f1.url);
    expect(applied.next.people.p1.documents?.some((d) => d.title === 'Mateo Portrait (1924)')).toBe(true);
    expect(applied.next.people.p1.bio).toBe(SYNTHETIC_DATA.people.p1.bio); // skipped proposal ignored
    expect(applied.next.unions.u1.marriage?.place).toBe('Registro Civil Sec. 4, Buenos Aires, Argentina');

    const createdId = applied.createdPersonIds[0];
    expect(applied.next.people[createdId].firstName).toBe('Joaquin');

    // Member suggestion diff contains only the changed people & unions
    const sug = buildSuggestionChangeFromProposals(SYNTHETIC_DATA, proposals, assets);
    expect(sug.appliedIds).toEqual(['fp-1', 'fp-2', 'fp-3']);
    expect(Object.keys(sug.change.people)).toContain('p1');
    expect(Object.keys(sug.change.unions)).toContain('u1');
  });
});
