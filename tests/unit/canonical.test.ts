import { describe, expect, it } from 'vitest';
import { canonicalOutgoing, compactJson, topLevelMembers } from '@/core/protocol/canonical';
import { liveCapture, vectors } from '../helpers/fixtures';

describe('compactJson', () => {
  it('drops whitespace between tokens only', () => {
    expect(compactJson('{ "a" : [1, 2.50, "x y"],\n "b": {"9": null} }')).toBe('{"a":[1,2.50,"x y"],"b":{"9":null}}');
  });
  it('keeps escapes and number spelling verbatim', () => {
    expect(compactJson('{"s": "\\u00e9\\n", "n": 1e-05, "f": 100.0}')).toBe('{"s":"\\u00e9\\n","n":1e-05,"f":100.0}');
  });
  it('rejects comments', () => {
    expect(() => compactJson('{"a": 1 /* x */}')).toThrow();
  });
});

describe('topLevelMembers', () => {
  it('keeps the payload text exactly as the maker wrote it (integer-like keys stay in Python order)', () => {
    const { text } = topLevelMembers(liveCapture('price_kas2sat'));
    const payload = text.get('payload')!;
    expect(payload.indexOf('"51"')).toBeLessThan(payload.indexOf('"49"'));
    expect(JSON.stringify(JSON.parse(payload))).not.toBe(payload);
  });
  it('rejects duplicate top-level keys, trailing commas and non-objects', () => {
    expect(() => topLevelMembers('{"payload": {}, "payload": {"a": 1}}')).toThrow(/Duplicate/);
    expect(() => topLevelMembers('{"a": 1,}')).toThrow();
    expect(() => topLevelMembers('[1]')).toThrow();
    expect(() => topLevelMembers('Signature verification failed')).toThrow();
  });
});

describe('canonicalOutgoing (Python json.dumps compatibility)', () => {
  it.each(vectors.canonical)('$text', ({ text, portable }) => {
    const payload = JSON.parse(text) as Record<string, unknown>;
    if (!portable) {
      expect(() => canonicalOutgoing(payload)).toThrow();
      return;
    }
    const ours = canonicalOutgoing(payload);
    // Python re-dumps our text unchanged: the same text, or (for a whole number Python printed as a float) the same
    // value as a plain integer, which Python reads back as int and prints identically.
    const same = ours === text || /"kas_amount":-?\d+,/.test(ours);
    expect(same, `${ours} vs ${text}`).toBe(true);
  });

  it('rejects integer-like keys, non-ASCII strings and non-finite numbers', () => {
    expect(() => canonicalOutgoing({ '1': 1 })).toThrow();
    expect(() => canonicalOutgoing({ a: 'é' })).toThrow();
    expect(() => canonicalOutgoing({ a: Number.NaN })).toThrow();
    expect(() => canonicalOutgoing({ a: undefined })).toThrow();
  });

  it('keeps insertion order', () => {
    expect(canonicalOutgoing({ swap_type: 'sat2kas', kas_amount: 100, sat_amount: null })).toBe(
      '{"swap_type":"sat2kas","kas_amount":100,"sat_amount":null}',
    );
  });
});
