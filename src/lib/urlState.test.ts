import { describe, it, expect, beforeEach, vi } from 'vitest';
import { oneOf, listOf, flag, gens, showGens, pick, hashParams, setHash, pushHash } from './urlState';

describe('urlState parsers', () => {
  it('parses oneOf and listOf values safely', () => {
    const parseSide = oneOf('all', 'father', 'mother');
    expect(parseSide('father')).toBe('father');
    expect(parseSide('invalid')).toBeUndefined();
    expect(parseSide(null)).toBeUndefined();

    const parseTags = listOf('birth', 'death', 'marriage');
    expect(parseTags('birth,marriage,unknown')).toEqual(['birth', 'marriage']);
    expect(parseTags(null)).toBeUndefined();
  });

  it('parses boolean flags, generation counts, and pick precedence', () => {
    expect(flag('1')).toBe(true);
    expect(flag('0')).toBe(false);
    expect(flag(null)).toBeUndefined();

    const parseGens = gens(10);
    expect(parseGens('all')).toBe(10);
    expect(parseGens('3')).toBe(3);
    expect(parseGens('0')).toBe(0);
    expect(parseGens('-1')).toBeUndefined();
    expect(parseGens('2.5')).toBeUndefined();
    expect(parseGens(null)).toBeUndefined();

    expect(showGens(10, 10)).toBe('all');
    expect(showGens(12, 10)).toBe('all');
    expect(showGens(3, 10)).toBe('3');

    expect(pick('link', 'mem', 'def')).toBe('link');
    expect(pick(undefined, 'mem', 'def')).toBe('mem');
    expect(pick(undefined, undefined, 'def')).toBe('def');
  });
});

describe('urlState hash helpers', () => {
  let currentHash = '';
  let replaceStateMock: ReturnType<typeof vi.fn>;
  let pushStateMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    currentHash = '#p=P1&view=map';
    replaceStateMock = vi.fn((_state: unknown, _title: string, url: string) => {
      const idx = url.indexOf('#');
      currentHash = idx >= 0 ? url.slice(idx) : '';
    });
    pushStateMock = vi.fn((_state: unknown, _title: string, url: string) => {
      const idx = url.indexOf('#');
      currentHash = idx >= 0 ? url.slice(idx) : '';
    });

    vi.stubGlobal('location', {
      pathname: '/app/',
      search: '',
      get hash() {
        return currentHash;
      },
    });
    vi.stubGlobal('history', {
      state: null,
      replaceState: replaceStateMock,
      pushState: pushStateMock,
    });
  });

  it('reads hash parameters and patches them via setHash and pushHash', () => {
    expect(hashParams().get('p')).toBe('P1');
    expect(hashParams().get('view')).toBe('map');

    setHash({ view: null, up: 4, keep: true });
    expect(replaceStateMock).toHaveBeenCalledTimes(1);
    expect(hashParams().get('view')).toBeNull();
    expect(hashParams().get('up')).toBe('4');
    expect(hashParams().get('keep')).toBe('true');

    // No-op patch should not call replaceState again
    setHash({ up: 4 });
    expect(replaceStateMock).toHaveBeenCalledTimes(1);

    pushHash({ p: 'P2', keep: false });
    expect(pushStateMock).toHaveBeenCalledTimes(1);
    expect(hashParams().get('p')).toBe('P2');
    expect(hashParams().get('keep')).toBeNull();
  });
});
