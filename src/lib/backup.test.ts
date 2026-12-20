import { describe, it, expect } from 'vitest';
import { buildBackupGedcom, buildFullBackupZip, inspectBackupZip, restoreBackupPreview } from './backup';
import { readZip } from './zip';
import type { FamilyData } from '../types';

function makeDuplicateNameFixture(): FamilyData {
  // Two distinct people sharing the EXACT same first & last name, each with their own portrait & PDF
  return {
    people: {
      'p-dup-1': {
        id: 'p-dup-1',
        firstName: 'David',
        lastName: 'Rivermont',
        firstNameHe: 'דוד',
        lastNameHe: 'ריברמונט',
        sex: 'M',
        deceased: true,
        birth: { date: '1920-04-12', place: 'Vienna, Austria' },
        death: { date: '1998-09-01', place: 'Haifa, Israel' },
        bio: 'Senior David Rivermont',
        facts: [{ label: 'Occupation', value: 'Architect' }],
        photo: 'https://example.invalid/photo-1.jpg',
        documents: [
          {
            id: 'doc-1',
            url: 'https://example.invalid/cert-1.pdf',
            name: 'birth-1920.pdf',
            kind: 'pdf',
            title: 'Birth certificate 1920',
          },
        ],
      },
      'p-dup-2': {
        id: 'p-dup-2',
        firstName: 'David',
        lastName: 'Rivermont',
        firstNameHe: 'דוד',
        lastNameHe: 'ריברמונט',
        sex: 'M',
        deceased: false,
        birth: { date: '1985-07-19', place: 'Tel Aviv, Israel' },
        bio: 'Junior David Rivermont',
        photo: 'https://example.invalid/photo-2.jpg',
        documents: [
          {
            id: 'doc-2',
            url: 'https://example.invalid/diploma-2.pdf',
            name: 'diploma.pdf',
            kind: 'pdf',
            title: 'University diploma',
          },
        ],
      },
    },
    unions: {
      'u-1': {
        id: 'u-1',
        partners: ['p-dup-1'],
        children: ['p-dup-2'],
        kind: 'married',
      },
    },
  };
}

describe('full backup & restore (GEDCOM + ZIP + unique person_id)', () => {
  it('generates standard GEDCOM 5.5.1 with unique @I_<id>@ xrefs and _UID tags', () => {
    const data = makeDuplicateNameFixture();
    const ged = buildBackupGedcom(data);
    expect(ged).toContain('0 HEAD');
    expect(ged).toContain('0 TRLR');
    expect(ged).toContain('0 @I_p-dup-1@ INDI');
    expect(ged).toContain('1 _UID p-dup-1');
    expect(ged).toContain('0 @I_p-dup-2@ INDI');
    expect(ged).toContain('1 _UID p-dup-2');
    expect(ged).toContain('0 @F_u-1@ FAM');
    expect(ged).toContain('1 CHIL @I_p-dup-2@');
  });

  it('round-trips duplicate-named people, photos, PDFs, native names, and facts with zero mislinked assets', async () => {
    const data = makeDuplicateNameFixture();
    const assetPayloads: Record<string, { bytes: Uint8Array; mimeType: string }> = {
      'https://example.invalid/photo-1.jpg': { bytes: new Uint8Array([1, 1, 1, 1]), mimeType: 'image/jpeg' },
      'https://example.invalid/cert-1.pdf': { bytes: new Uint8Array([2, 2, 2, 2]), mimeType: 'application/pdf' },
      'https://example.invalid/photo-2.jpg': { bytes: new Uint8Array([3, 3, 3, 3]), mimeType: 'image/jpeg' },
      'https://example.invalid/diploma-2.pdf': { bytes: new Uint8Array([4, 4, 4, 4]), mimeType: 'application/pdf' },
    };

    const built = await buildFullBackupZip({
      data,
      treeName: 'Rivermont Synthetic Tree',
      fetchAsset: async (url) => assetPayloads[url] ?? null,
    });

    expect(built.stats).toEqual({ people: 2, unions: 1, photos: 2, docs: 2, failedAssets: 0 });

    // Verify ZIP entries directly
    const entries = await readZip(built.bytes);
    expect(entries.has('tree.ged')).toBe(true);
    expect(entries.has('metadata.json')).toBe(true);
    expect(entries.has('media/photos/p-dup-1/portrait.jpg')).toBe(true);
    expect(entries.has('media/photos/p-dup-2/portrait.jpg')).toBe(true);
    expect(entries.has('media/docs/p-dup-1/doc-1.pdf')).toBe(true);
    expect(entries.has('media/docs/p-dup-2/doc-2.pdf')).toBe(true);

    // Validate & preview
    const preview = await inspectBackupZip(built.bytes);
    expect(preview.valid).toBe(true);
    expect(preview.errors).toEqual([]);
    expect(preview.warnings).toEqual([]);
    expect(preview.peopleCount).toBe(2);
    expect(preview.unionsCount).toBe(1);
    expect(preview.photosCount).toBe(2);
    expect(preview.docsCount).toBe(2);

    // Restore into a fresh tree and verify EVERY asset re-links to its exact person_id & payload
    const uploadedPhotos = new Map<string, number>();
    const uploadedDocs = new Map<string, number>();

    const restored = await restoreBackupPreview(preview, {
      uploadPhoto: async (personId, blob) => {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        uploadedPhotos.set(personId, bytes[0]);
        return `https://restored.invalid/photos/${personId}.jpg`;
      },
      uploadFile: async (personId, blob, fileName) => {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        uploadedDocs.set(`${personId}:${fileName}`, bytes[0]);
        return `https://restored.invalid/docs/${personId}/${fileName}`;
      },
    });

    expect(restored.people['p-dup-1'].photo).toBe('https://restored.invalid/photos/p-dup-1.jpg');
    expect(restored.people['p-dup-2'].photo).toBe('https://restored.invalid/photos/p-dup-2.jpg');
    expect(uploadedPhotos.get('p-dup-1')).toBe(1);
    expect(uploadedPhotos.get('p-dup-2')).toBe(3);

    expect(restored.people['p-dup-1'].documents?.[0].url).toBe('https://restored.invalid/docs/p-dup-1/birth-1920.pdf');
    expect(restored.people['p-dup-2'].documents?.[0].url).toBe('https://restored.invalid/docs/p-dup-2/diploma.pdf');
    expect(uploadedDocs.get('p-dup-1:birth-1920.pdf')).toBe(2);
    expect(uploadedDocs.get('p-dup-2:diploma.pdf')).toBe(4);

    // Native-script names & custom facts preserved
    expect(restored.people['p-dup-1'].firstNameHe).toBe('דוד');
    expect(restored.people['p-dup-1'].facts).toEqual([{ label: 'Occupation', value: 'Architect' }]);
    expect(restored.unions['u-1'].children).toEqual(['p-dup-2']);
  });

  it('rejects corrupt non-ZIP archives cleanly', async () => {
    const preview = await inspectBackupZip(new TextEncoder().encode('not a zip file'));
    expect(preview.valid).toBe(false);
    expect(preview.errors.length).toBeGreaterThan(0);
  });
});
