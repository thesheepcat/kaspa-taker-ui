import { describe, expect, it } from 'vitest';
import { impliedKasRange, kasInOffer, offerRange, offerTiers } from '@/core/p2p/offers';

// From the live capture (tests/fixtures/live/p2p.jsonl).
const OFFERS = {
  sat2kas: [
    { price: 54, min_amount: 200, max_amount: 500 },
    { price: 55, min_amount: 250, max_amount: 750 },
  ],
  kas2sat: [
    { price: 50, min_amount: 200, max_amount: 1500 },
    { price: 'x', min_amount: 1, max_amount: 2 },
    { price: 49, min_amount: 9, max_amount: 3 },
  ],
};

describe('offers', () => {
  it('keeps valid tiers only, lowest first', () => {
    expect(offerTiers(OFFERS, 'kas2sat')).toEqual([{ price: 50, min_amount: 200, max_amount: 1500 }]);
    expect(offerTiers(null, 'sat2kas')).toEqual([]);
    expect(offerTiers({ sat2kas: 'nope' }, 'sat2kas')).toEqual([]);
  });

  it('summarises the range in KAS', () => {
    const r = offerRange(OFFERS, 'sat2kas')!;
    expect(r).toMatchObject({ minKas: 200, maxKas: 750, minPrice: 54, maxPrice: 55 });
    expect(offerRange({}, 'kas2sat')).toBeNull();
  });

  it('checks an amount against the tiers, gaps included', () => {
    const gap = offerRange(
      {
        sat2kas: [
          { price: 50, min_amount: 1, max_amount: 5 },
          { price: 52, min_amount: 10, max_amount: 20 },
        ],
      },
      'sat2kas',
    )!;
    expect(kasInOffer(gap, 3)).toBe(true);
    expect(kasInOffer(gap, 7)).toBe(false);
    expect(kasInOffer(gap, 20)).toBe(true);
    expect(kasInOffer(gap, 21)).toBe(false);
  });

  it('converts sats to the implied KAS span', () => {
    const r = offerRange(OFFERS, 'sat2kas')!;
    const [lo, hi] = impliedKasRange(r, 11_000);
    expect(lo).toBeCloseTo(200, 0);
    expect(hi).toBeCloseTo(203.7, 1);
  });
});
