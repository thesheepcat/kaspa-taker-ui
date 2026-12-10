import { describe, expect, it } from 'vitest';
import { pyRound } from '@/core/pymath';
import { formatSompi, kasToSompi, parseKas } from '@/core/units';

describe('pyRound (half to even)', () => {
  it.each([
    [0.5, 0],
    [1.5, 2],
    [2.5, 2],
    [-0.5, 0],
    [-1.5, -2],
    [2.4999, 2],
    [2.5001, 3],
  ])('%d → %d', (x, r) => expect(pyRound(x) + 0).toBe(r));
});

describe('units', () => {
  it('kasToSompi is round(kas * 1e8)', () => {
    expect(kasToSompi(100.001815)).toBe(10000181500n);
    expect(kasToSompi(0.1 + 0.2)).toBe(30000000n);
    expect(kasToSompi(1e-8)).toBe(1n);
  });
  it('formats and parses exact KAS amounts', () => {
    expect(formatSompi(10000181500n)).toBe('100.001815');
    expect(formatSompi(100000000n)).toBe('1');
    expect(formatSompi(1n)).toBe('0.00000001');
    expect(parseKas('12.5')).toBe(1250000000n);
    expect(parseKas(' 0.00000001 ')).toBe(1n);
    expect(parseKas('1.000000001')).toBeUndefined();
    expect(parseKas('-1')).toBeUndefined();
    expect(parseKas('abc')).toBeUndefined();
  });
});
