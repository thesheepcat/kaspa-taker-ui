import { describe, expect, it } from 'vitest';
import { estimateFundingMass, estimateSpendMass, feeFor, localKasFees } from '@/core/chain/mass';
import { vectors } from '../helpers/fixtures';

/**
 * WASM is authoritative (spec §4.5). These deltas against satkas' Python estimates are recorded so that a change in a
 * newer SDK (or in satkas) is noticed; they are not errors.
 */
const SPEND_DELTA = 66n;

describe('mass from WASM vs satkas ktx_mass', () => {
  it.each(vectors.masses)('$sompi sompi', (v) => {
    const sompi = BigInt(v.sompi);
    const spend = estimateSpendMass(sompi);
    const funding = estimateFundingMass(sompi);
    // Storage-mass dominated cases agree exactly; compute-mass ones differ by a fixed amount.
    if (BigInt(v.spend) > 10_000n) expect(spend).toBe(BigInt(v.spend));
    else expect(spend - BigInt(v.spend)).toBe(SPEND_DELTA);
    if (BigInt(v.funding) > 10_000n) expect(funding).toBe(BigInt(v.funding));
    else expect(funding - BigInt(v.funding)).toBe(SPEND_DELTA);
  });
});

describe('fees', () => {
  it('rounds feerate × mass like Python round()', () => {
    expect(feeFor(1881n, 100)).toBe(188100n);
    expect(feeFor(3n, 0.5)).toBe(2n);
    expect(feeFor(5n, 0.5)).toBe(2n);
    expect(() => feeFor(1n, 0)).toThrow();
  });

  it('local KAS fee estimates are in KAS', () => {
    const { kasSpend, kasFund } = localKasFees(100, 1);
    expect(kasSpend).toBeCloseTo(0.00001881, 10);
    expect(kasFund).toBeGreaterThan(0);
  });
});
