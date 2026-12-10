import { describe, expect, it } from 'vitest';
import { openEnvelope } from '@/core/protocol/envelope';
import { QuotePayload } from '@/core/protocol/schemas';
import {
  assertFeesNotFraud,
  assertInitMatchesQuote,
  assertQuoteSane,
  expectedLocks,
  feesOf,
  lnFeeCap,
  quoteRequestPayload,
  type Named,
} from '@/core/swap/quote';
import { SwapRejected } from '@/core/swap/errors';
import { LIVE_NOW, liveCapture, vectors } from '../helpers/fixtures';

describe('expectedLocks vs satkas Taker._expected_locks', () => {
  it.each(vectors.locks.map((v, i) => ({ ...v, i })))('#$i $swapType', (v) => {
    expect(expectedLocks(v.swapType, v.named as Named, v.price, v.fees)).toEqual(v.locks);
  });
});

function liveQuote(name: 'quote_sat2kas' | 'quote_kas2sat') {
  return QuotePayload.parse(openEnvelope(liveCapture(name)).payload);
}

describe('assertQuoteSane on live quotes', () => {
  it('sat2kas, 100 KAS to receive', () => {
    const q = liveQuote('quote_sat2kas');
    expect(() => assertQuoteSane({ swapType: 'sat2kas', named: { kas: 100 } }, q, { now: LIVE_NOW })).not.toThrow();
  });
  it('kas2sat, 100 KAS to send', () => {
    const q = liveQuote('quote_kas2sat');
    expect(() => assertQuoteSane({ swapType: 'kas2sat', named: { kas: 100 } }, q, { now: LIVE_NOW })).not.toThrow();
  });
  it('rejects an expired quote, an answer to another amount and moved locks', () => {
    const q = liveQuote('quote_sat2kas');
    const req = { swapType: 'sat2kas', named: { kas: 100 } } as const;
    expect(() => assertQuoteSane(req, q, { now: q.valid_until! + 1 })).toThrow(/expired/);
    expect(() => assertQuoteSane({ ...req, named: { kas: 99 } }, q, { now: LIVE_NOW })).toThrow(SwapRejected);
    expect(() => assertQuoteSane(req, { ...q, sat_amount: q.sat_amount + 5 }, { now: LIVE_NOW })).toThrow(/Sat lock/);
    expect(() => assertQuoteSane(req, { ...q, kas_amount: q.kas_amount + 0.01 }, { now: LIVE_NOW })).toThrow(
      SwapRejected,
    );
  });
  it('rejects fees far above our own estimate', () => {
    const q = liveQuote('quote_kas2sat');
    const req = { swapType: 'kas2sat', named: { kas: 100 } } as const;
    expect(() => assertQuoteSane(req, q, { now: LIVE_NOW, local: { kas_spend: 0.0001, kas_fund: 0.0001 } })).toThrow(
      /local estimate/,
    );
  });
});

describe('fee fraud', () => {
  const zero = feesOf({});
  it('caps the LN fee at max(20 sats, 2 %)', () => {
    expect(lnFeeCap(100)).toBe(20);
    expect(lnFeeCap(10_000)).toBe(200);
    expect(() => assertFeesNotFraud({ ...zero, ln_fee: 20 }, {}, 100)).not.toThrow();
    expect(() => assertFeesNotFraud({ ...zero, ln_fee: 21 }, {}, 100)).toThrow(/LN fee/);
    expect(() => assertFeesNotFraud({ ...zero, ln_fee: 201 }, {}, 10_000)).toThrow(/LN fee/);
  });
  it('rejects negative and absurd fees', () => {
    expect(() => assertFeesNotFraud({ ...zero, kas_spend: -1 }, {}, 1000)).toThrow(/absurd/);
    expect(() => assertFeesNotFraud({ ...zero, kas_fund: 101 }, {}, 1000)).toThrow(/absurd/);
  });
});

describe('requests and init checks', () => {
  it('quote request payload has exactly one amount, in signing order', () => {
    expect(JSON.stringify(quoteRequestPayload({ swapType: 'kas2sat', named: { sat: 5000 } }))).toBe(
      '{"swap_type":"kas2sat","kas_amount":null,"sat_amount":5000}',
    );
  });
  it('init must match the quote within 1e-8 KAS and 1 sat', () => {
    const q = { kas_amount: 100.001815, sat_amount: 5379 };
    expect(() => assertInitMatchesQuote(q, { kas_amount: 100.001815, sat_amount: 5380 })).not.toThrow();
    expect(() => assertInitMatchesQuote(q, { kas_amount: 100.00182, sat_amount: 5379 })).toThrow(/KAS/);
    expect(() => assertInitMatchesQuote(q, { kas_amount: 100.001815, sat_amount: 5381 })).toThrow(/Sat/);
  });
});
