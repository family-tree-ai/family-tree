import { describe, expect, it } from 'vitest';
import { decodeGedcomBytes, parseGedcom, parseGedcomDate } from './gedcomImport';

describe('GEDCOM browser importer (Issue #23)', () => {
  it('parses UTF-8 GEDCOM with custom tags (_MARNM, _HEB, _UID) and date qualifiers', () => {
    const sample = [
      '0 HEAD',
      '1 CHAR UTF-8',
      '0 @I1@ INDI',
      '1 NAME Miriam /Levi/',
      '2 _MARNM Cohen',
      '2 _HEB מרים /לוי/',
      '1 SEX F',
      '1 BIRT',
      '2 DATE ABT 14 MAR 1902',
      '2 PLAC Salonika',
      '1 DEAT',
      '2 DATE 1984',
      '1 _UID ext-001',
      '0 @I2@ INDI',
      '1 NAME David /Cohen/',
      '1 SEX M',
      '1 BIRT',
      '2 DATE 1995',
      '0 @F1@ FAM',
      '1 WIFE @I1@',
      '1 CHIL @I2@',
      '1 MARR',
      '2 DATE 1925',
      '0 TRLR',
    ].join('\n');

    const preview = parseGedcom(sample, 'test');
    expect(preview.errors).toHaveLength(0);
    expect(preview.stats.peopleCount).toBe(2);
    expect(preview.stats.unionsCount).toBe(1);
    expect(preview.stats.deceasedCount).toBe(1);
    expect(preview.stats.livingCount).toBe(1);

    const miriam = preview.data.people['test-p1'];
    expect(miriam.firstName).toBe('Miriam');
    expect(miriam.lastName).toBe('Levi');
    expect(miriam.marriedName).toBe('Cohen');
    expect(miriam.firstNameHe).toBe('מרים');
    expect(miriam.lastNameHe).toBe('לוי');
    expect(miriam.birth).toEqual({ date: '1902-03-14', qualifier: 'about', place: 'Salonika' });
    expect(miriam.deceased).toBe(true);
    expect(miriam.externalId).toBe('ext-001');

    const david = preview.data.people['test-p2'];
    expect(david.deceased).toBe(false);
    expect(preview.data.unions['test-u1'].children).toEqual(['test-p2']);
  });

  it('decodes Windows-1255 Hebrew GEDCOM bytes cleanly', () => {
    // "0 HEAD\n1 CHAR WINDOWS-1255\n0 @I1@ INDI\n1 NAME " + Hebrew "דוד" (0xE3 0xE5 0xE3) + " /כהן/\n0 TRLR"
    const prefix = Array.from('0 HEAD\n1 CHAR WINDOWS-1255\n0 @I1@ INDI\n1 NAME ').map((c) => c.charCodeAt(0));
    const hebDavid = [0xe3, 0xe5, 0xe3]; // דוד
    const suffix = Array.from(' /Levi/\n0 TRLR').map((c) => c.charCodeAt(0));
    const bytes = new Uint8Array([...prefix, ...hebDavid, ...suffix]);

    const decoded = decodeGedcomBytes(bytes);
    expect(decoded.encoding).toBe('WINDOWS-1255');
    expect(decoded.text).toContain('דוד');

    const preview = parseGedcom(bytes, 'w1255');
    expect(preview.encoding).toBe('WINDOWS-1255');
    expect(preview.data.people['w1255-p1'].firstName).toBe('דוד');
  });

  it('decodes ANSEL combining diacritics into NFC Unicode', () => {
    // ANSEL: 0xE8 (umlaut) before 'o' -> 'ö', 0xE2 (acute) before 'e' -> 'é'
    const prefix = Array.from('0 HEAD\n1 CHAR ANSEL\n0 @I1@ INDI\n1 NAME Ren').map((c) => c.charCodeAt(0));
    const middle = [0xe2, 'e'.charCodeAt(0), ' '.charCodeAt(0), '/'.charCodeAt(0), 'L'.charCodeAt(0), 0xe8, 'o'.charCodeAt(0), 'w'.charCodeAt(0), '/'.charCodeAt(0)];
    const suffix = Array.from('\n0 TRLR').map((c) => c.charCodeAt(0));
    const bytes = new Uint8Array([...prefix, ...middle, ...suffix]);

    const preview = parseGedcom(bytes, 'ansel');
    expect(preview.encoding).toBe('ANSEL');
    expect(preview.data.people['ansel-p1'].firstName).toBe('René');
    expect(preview.data.people['ansel-p1'].lastName).toBe('Löw');
  });

  it('reports clear errors for empty/invalid GEDCOM input and parses date qualifiers', () => {
    const bad = parseGedcom('not a gedcom file');
    expect(bad.errors.length).toBeGreaterThan(0);
    expect(parseGedcomDate('BEF 1880')).toEqual({ date: '1880', qualifier: 'before' });
    expect(parseGedcomDate('AFT NOV 1918')).toEqual({ date: '1918-11', qualifier: 'after' });
  });
});
