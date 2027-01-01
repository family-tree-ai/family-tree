import { describe, expect, it } from 'vitest';
import { LANGS, isRtl, translate, type Lang } from './i18n';
import { SAMPLE_FINDINGS, SAMPLE_HOME_ID, SAMPLE_TREE_DATA } from '../data/sampleTree';

describe('10-language localization & RTL support (Issue #29)', () => {
  it('supports all 10 required languages with RTL enabled for Hebrew and Arabic only', () => {
    const codes = LANGS.map((l) => l.code);
    expect(codes).toHaveLength(10);
    expect(codes).toEqual(expect.arrayContaining(['en', 'he', 'fr', 'es', 'pt', 'de', 'ru', 'ar', 'ja', 'zh']));

    for (const code of codes as Lang[]) {
      expect(isRtl(code)).toBe(code === 'he' || code === 'ar');
      expect(translate(code, 'landingHeroTitle').length).toBeGreaterThan(5);
      expect(translate(code, 'landingSeeSample').length).toBeGreaterThan(2);
      // Secondary keys fall back cleanly to English without returning undefined
      expect(translate(code, 'privacyReadPolicy').length).toBeGreaterThan(2);
    }
  });

  it('provides a valid fictional interactive sample tree with home person and sourced finding', () => {
    expect(SAMPLE_TREE_DATA.people[SAMPLE_HOME_ID]).toBeDefined();
    expect(Object.keys(SAMPLE_TREE_DATA.people).length).toBeGreaterThanOrEqual(6);
    expect(Object.keys(SAMPLE_TREE_DATA.unions).length).toBeGreaterThanOrEqual(2);
    expect(SAMPLE_FINDINGS.length).toBeGreaterThanOrEqual(1);
    expect(SAMPLE_TREE_DATA.people[SAMPLE_FINDINGS[0].personId]).toBeDefined();
  });
});
