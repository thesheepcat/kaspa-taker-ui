import { describe, expect, it } from 'vitest';
import type { SwapRecord } from '@/core/swap/record';
import type { SwapEvent } from '@/core/swap/status';
import { swapView } from '@/lib/swap-view';

const NOW = 1_800_000_000_000;

function record(over: Partial<SwapRecord>): SwapRecord {
  return {
    id: 'x',
    schema: 1,
    createdAt: NOW,
    updatedAt: NOW,
    direction: 'sat2kas',
    status: 'OPENED',
    maker: { pubkey: 'p', swapEndpoint: 'e' },
    identityPrivKey: 'k',
    contractPrivKey: 'k',
    contractAddress: 'a',
    quote: { type: 'swap_quote', kas_amount: 100, sat_amount: 5000, price: 50 },
    quoteText: '{}',
    kasLockSompi: '10000000000',
    satLock: 5000,
    price: 50,
    invoice: 'lnbc',
    paymentHash: 'h',
    timelockMs: NOW + 3_600_000,
    p2shAddress: 'kaspa:p',
    fundedSeen: false,
    events: [],
    ...over,
  };
}

const states = (r: SwapRecord, ev?: SwapEvent, now = NOW) => swapView(r, ev, now).steps.map((s) => s.state);
const phase = (r: SwapRecord, ev?: SwapEvent, now = NOW) => swapView(r, ev, now).phase;

describe('swap view, LN → KAS', () => {
  it('walks the steps', () => {
    expect(phase(record({ status: 'INIT', p2shAddress: undefined }))).toBe('starting');
    expect(states(record({ status: 'INIT' }))).toEqual(['complete', 'current', 'upcoming', 'upcoming', 'upcoming']);
    expect(phase(record({}), { status: 'waiting_funding' })).toBe('maker_funding');
    expect(phase(record({}), { status: 'waiting_confirmations' })).toBe('confirmations');
    expect(states(record({}), { status: 'waiting_confirmations' })[2]).toBe('current');
    const pay = record({ readyToPayAt: NOW, fundedSeen: true });
    expect(phase(pay, { status: 'waiting_user_payment' })).toBe('pay');
    expect(swapView(pay, undefined, NOW).tone).toBe('action');
    expect(states(pay)[3]).toBe('current');
    expect(phase(record({ status: 'FUNDED', secret: 's' }))).toBe('redeeming');
    expect(phase(record({ status: 'COMPLETING' }))).toBe('settling');
    expect(states(record({ status: 'COMPLETED' }))).toEqual(Array(5).fill('complete'));
  });

  it('warns not to pay when too little time is left', () => {
    expect(phase(record({}), { status: 'expired', error: 'Too little time' })).toBe('do_not_pay');
  });

  it('marks where an expired or failed swap stopped', () => {
    expect(states(record({ status: 'FAILED', p2shAddress: undefined }))[1]).toBe('failed');
    expect(states(record({ status: 'EXPIRED' }))[2]).toBe('failed');
    expect(states(record({ status: 'EXPIRED', readyToPayAt: NOW }))[3]).toBe('failed');
  });
});

describe('swap view, KAS → LN', () => {
  const k = (over: Partial<SwapRecord>) => record({ direction: 'kas2sat', ...over });

  it('walks the steps', () => {
    expect(phase(k({}), { status: 'waiting_funding' })).toBe('user_funding');
    expect(swapView(k({}), undefined, NOW).tone).toBe('action');
    expect(phase(k({ status: 'FUNDED', fundedSeen: true }), { status: 'monitoring' })).toBe('maker_paying');
    expect(states(k({ status: 'FUNDED' }))[3]).toBe('current');
    expect(states(k({ status: 'COMPLETED' }))).toEqual(Array(5).fill('complete'));
  });

  it('shows the refund path after lock time + grace', () => {
    const funded = k({ status: 'FUNDED', fundedSeen: true });
    expect(phase(funded, undefined, NOW + 3_600_000 + 180_000)).toBe('refunding');
    const v = swapView(k({ status: 'REFUNDING' }), undefined, NOW);
    expect(v.steps[4]!.label).toBe('Refund');
    expect(v.steps[3]!.state).toBe('failed');
    const done = swapView(k({ status: 'REFUNDED' }), undefined, NOW);
    expect(done.steps.map((s) => s.state)).toEqual(['complete', 'complete', 'complete', 'failed', 'complete']);
  });

  it('closes funding 5 minutes before the invoice expires', () => {
    expect(phase(k({}), undefined, NOW + 3_600_000 - 300_000 - 1)).toBe('user_funding');
    expect(phase(k({}), undefined, NOW + 3_600_000 - 300_000)).toBe('funding_closed');
    expect(swapView(k({}), undefined, NOW + 3_600_000).tone).toBe('warning');
  });

  it('an expiry before funding stops at Funding', () => {
    expect(states(k({ status: 'EXPIRED' }))[2]).toBe('failed');
  });
});
