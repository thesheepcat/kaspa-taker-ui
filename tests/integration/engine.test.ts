// Swap engine decisions with in-process doubles (spec §11.2). Script execution itself is proven on mainnet (E2E).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { kaspa } from '@/core/wasm';
import { SwapEngine, type EngineSettings, type RecordStore } from '@/core/swap/engine';
import type { SwapRecord } from '@/core/swap/record';
import {
  ContractMismatch,
  MakerIdentityMismatch,
  PreimageInvalid,
  SwapExpired,
  SwapRejected,
} from '@/core/swap/errors';
import { REFUND_GRACE_MS } from '@/core/swap/constants';
import { kasToSompi } from '@/core/units';
import { FakeChain } from '../doubles/fake-chain';
import { MockMaker } from '../doubles/mock-maker';
import { makeInvoice } from '../helpers/ln';

const SETTINGS: EngineSettings = {
  minDaaConfirmations: 150,
  kas2satMinInvoiceRemainingS: 15 * 60,
  lnFeeCap: { minSats: 20, ratio: 0.02 },
};

class MemoryStore implements RecordStore {
  records: SwapRecord[] = [];
  saves = 0;
  load() {
    return structuredClone(this.records);
  }
  save(records: SwapRecord[]) {
    this.records = structuredClone(records);
    this.saves++;
    return Promise.resolve();
  }
}

const address = () => {
  const kp = kaspa.Keypair.random();
  const a = kp.toAddress('mainnet').toString();
  kp.free();
  return a;
};

let chain: FakeChain;
let maker: MockMaker;
let store: MemoryStore;
let engine: SwapEngine;

function newEngine() {
  return new SwapEngine({
    chain,
    store,
    makerClient: () => maker.client(),
    settings: () => SETTINGS,
  });
}

const tick = (ms = 2000) => vi.advanceTimersByTimeAsync(ms);
const status = (id: string) => engine.record(id)!.status;
const event = (id: string) => engine.getSnapshot().events[id];

async function until(cond: () => boolean, maxMs = 60_000) {
  for (let t = 0; t <= maxMs; t += 2000) {
    if (cond()) return;
    await tick();
  }
  throw new Error('condition not reached');
}

const makerRef = () => ({ pubkey: maker.pubkey, swapEndpoint: maker.endpoint });

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  chain = new FakeChain();
  maker = new MockMaker(chain);
  store = new MemoryStore();
  engine = newEngine();
});
afterEach(() => {
  engine.stop();
  vi.useRealTimers();
});

describe('LN → KAS (sat2kas)', () => {
  async function opened(kas = 100) {
    const draft = await engine.quote(makerRef(), { swapType: 'sat2kas', named: { kas } });
    const payout = address();
    const id = await engine.startSat2Kas(draft, payout);
    return { id, payout, draft };
  }

  it('happy path: funding, confirmations, payment, redeem, settlement', async () => {
    const { id, payout } = await opened();
    expect(status(id)).toBe('OPENED');
    const r = engine.record(id)!;
    expect(r.p2shAddress).toBe(maker.lastP2sh);
    expect(store.records.find((x) => x.id === id)?.status).toBe('OPENED');

    await tick();
    expect(event(id)?.status).toBe('waiting_confirmations');
    chain.daa += 150n;
    await until(() => engine.record(id)!.readyToPayAt !== undefined);
    expect(engine.record(id)!.readyToPayAt).toBeDefined();

    await expect(engine.submitPreimage(id, 'ab'.repeat(32))).rejects.toBeInstanceOf(PreimageInvalid);
    await engine.submitPreimage(id, maker.lastInvoice!.preimage);
    expect(store.records.find((x) => x.id === id)?.secret).toBe(maker.lastInvoice!.preimage);

    await until(() => status(id) === 'COMPLETING');
    const tx = chain.submitted[0]!;
    expect(tx.lockTime).toBe(0n);
    expect(tx.outputs).toHaveLength(1);
    expect(tx.outputs[0]!.address).toBe(payout);
    expect(tx.inputs[0]!.signatureScript).toContain(maker.lastInvoice!.preimage);
    expect(tx.outputs[0]!.value).toBeLessThan(kasToSompi(maker.lastKasLock));
    expect(engine.record(id)!.spendTxid).toBe(tx.txid);

    chain.daa += 150n;
    await until(() => status(id) === 'COMPLETED');
    expect(event(id)?.status).toBe('completed');
  });

  it('retries a failing redeem broadcast and sends the same transaction', async () => {
    const { id } = await opened();
    chain.daa += 150n;
    await until(() => engine.record(id)!.readyToPayAt !== undefined);
    chain.failSubmits = 3;
    await engine.submitPreimage(id, maker.lastInvoice!.preimage);
    await until(() => status(id) === 'COMPLETING', 30_000);
    expect(chain.submitted).toHaveLength(1);
    expect(engine.record(id)!.events.some((e) => e.status === 'COMPLETING')).toBe(true);
  });

  it('expires when the invoice runs out before the maker funds', async () => {
    maker.behaviour.autoFund = false;
    maker.behaviour.invoiceExpiry = 600;
    const { id } = await opened();
    await tick();
    expect(event(id)?.status).toBe('waiting_funding');
    await vi.advanceTimersByTimeAsync(601_000);
    await until(() => status(id) === 'EXPIRED');
  });

  it('does not offer the invoice when too little time is left', async () => {
    maker.behaviour.invoiceExpiry = 400;
    const { id } = await opened();
    await vi.advanceTimersByTimeAsync(350_000);
    chain.daa += 150n;
    await tick();
    expect(event(id)?.status).toBe('expired');
    expect(engine.record(id)!.readyToPayAt).toBeUndefined();
  });

  it('accepts the preimage after expiry while the contract is still funded, then too late after the grace', async () => {
    const { id } = await opened();
    chain.daa += 150n;
    await until(() => engine.record(id)!.readyToPayAt !== undefined);
    await vi.advanceTimersByTimeAsync(3600_000);
    await tick();
    expect(event(id)?.status).toBe('waiting_user_payment');
    expect(event(id)?.error).toMatch(/expired/);
    await vi.advanceTimersByTimeAsync(REFUND_GRACE_MS);
    await expect(engine.submitPreimage(id, maker.lastInvoice!.preimage)).rejects.toBeInstanceOf(SwapExpired);
  });

  it('reports "too late" when the maker reclaims the contract first', async () => {
    const { id } = await opened();
    chain.daa += 150n;
    await until(() => engine.record(id)!.readyToPayAt !== undefined);
    chain.sweep(maker.lastP2sh!);
    await until(() => status(id) === 'EXPIRED');
    expect(engine.record(id)!.error).toMatch(/reclaimed/);
  });

  it('fails on a contract mismatch, before anything is at stake', async () => {
    maker.behaviour.wrongP2sh = true;
    const draft = await engine.quote(makerRef(), { swapType: 'sat2kas', named: { kas: 100 } });
    await expect(engine.startSat2Kas(draft, address())).rejects.toBeInstanceOf(ContractMismatch);
    expect(engine.getSnapshot().records[0]!.status).toBe('FAILED');
  });

  it('fails when the maker answers with other amounts', async () => {
    maker.behaviour.initKasDelta = -1;
    const draft = await engine.quote(makerRef(), { swapType: 'sat2kas', named: { kas: 100 } });
    await expect(engine.startSat2Kas(draft, address())).rejects.toBeInstanceOf(SwapRejected);
  });

  it('cancel is allowed before a preimage exists', async () => {
    const { id } = await opened();
    expect(engine.canCancel(id)).toBe(true);
    await engine.cancel(id);
    expect(status(id)).toBe('EXPIRED');
    expect(engine.record(id)!.error).toBe('Cancelled');
  });
});

describe('quotes', () => {
  it('rejects responses signed by another key', async () => {
    maker.behaviour.impostor = true;
    await expect(engine.quote(makerRef(), { swapType: 'sat2kas', named: { kas: 100 } })).rejects.toBeInstanceOf(
      MakerIdentityMismatch,
    );
  });

  it('rejects absurd fees', async () => {
    maker.behaviour.fees = { ...maker.behaviour.fees, ln_fee: 500 };
    await expect(engine.quote(makerRef(), { swapType: 'kas2sat', named: { kas: 100 } })).rejects.toBeInstanceOf(
      SwapRejected,
    );
  });

  it('refuses to start on an expired quote', async () => {
    const draft = await engine.quote(makerRef(), { swapType: 'sat2kas', named: { kas: 100 } });
    vi.advanceTimersByTime(61_000);
    await expect(engine.startSat2Kas(draft, address())).rejects.toBeInstanceOf(SwapExpired);
  });
});

describe('KAS → LN (kas2sat)', () => {
  async function opened(expiry = 3600) {
    const draft = await engine.quote(makerRef(), { swapType: 'kas2sat', named: { kas: 100 } });
    const invoice = makeInvoice({ sats: draft.quote.sat_amount, timestamp: Math.floor(Date.now() / 1000), expiry });
    const refund = address();
    const id = await engine.startKas2Sat(draft, refund, invoice.invoice);
    return { id, refund, lock: kasToSompi(draft.quote.kas_amount), draft };
  }

  it('refuses an invoice with less than 15 minutes left or the wrong amount', async () => {
    const draft = await engine.quote(makerRef(), { swapType: 'kas2sat', named: { kas: 100 } });
    const now = Math.floor(Date.now() / 1000);
    const short = makeInvoice({ sats: draft.quote.sat_amount, timestamp: now, expiry: 600 });
    await expect(engine.startKas2Sat(draft, address(), short.invoice)).rejects.toThrow(/15 minutes/);
    const wrong = makeInvoice({ sats: draft.quote.sat_amount + 10, timestamp: now, expiry: 3600 });
    await expect(engine.startKas2Sat(draft, address(), wrong.invoice)).rejects.toThrow(/needs/);
    expect(maker.requests.filter((r) => r.type === 'init_swap')).toHaveLength(0);
  });

  it('happy path: funded, the maker redeems, completed', async () => {
    const { id, lock } = await opened();
    await tick();
    expect(event(id)?.status).toBe('waiting_funding');
    chain.fund(engine.record(id)!.p2shAddress!, lock);
    await until(() => status(id) === 'FUNDED');
    await tick();
    expect(event(id)?.status).toBe('monitoring');
    chain.sweep(engine.record(id)!.p2shAddress!);
    await until(() => status(id) === 'COMPLETED');
  });

  it('shows partial funding, and cancel is refused once funds are in', async () => {
    const { id, lock } = await opened();
    chain.fund(engine.record(id)!.p2shAddress!, lock / 2n);
    await tick();
    expect(event(id)?.status).toBe('waiting_funding');
    expect(event(id)?.funded).toBe(lock / 2n);
    await expect(engine.cancel(id)).rejects.toThrow(/holds funds/);
    expect(status(id)).toBe('OPENED');
  });

  it('cancel is refused when the chain cannot be read', async () => {
    const { id } = await opened();
    chain.down = true;
    await expect(engine.cancel(id)).rejects.toThrow(/Cannot check/);
  });

  it('refunds after lock time + grace when the maker does not redeem', async () => {
    const { id, lock, refund } = await opened();
    chain.fund(engine.record(id)!.p2shAddress!, lock);
    await until(() => status(id) === 'FUNDED');
    await vi.advanceTimersByTimeAsync(3600_000);
    await tick();
    expect(chain.submitted).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(REFUND_GRACE_MS);
    await until(() => status(id) === 'REFUNDING');
    const tx = chain.submitted[0]!;
    expect(tx.lockTime).toBe(BigInt(engine.record(id)!.timelockMs));
    expect(tx.inputs.every((i) => i.sequence === 0n)).toBe(true);
    expect(tx.outputs[0]!.address).toBe(refund);
    chain.daa += 150n;
    await until(() => status(id) === 'REFUNDED');
  });

  it('refunds late partial funding too', async () => {
    const { id, lock } = await opened(1000);
    chain.fund(engine.record(id)!.p2shAddress!, lock / 3n);
    await vi.advanceTimersByTimeAsync(1001_000);
    await until(() => status(id) === 'FUNDED');
    await vi.advanceTimersByTimeAsync(REFUND_GRACE_MS);
    await until(() => status(id) === 'REFUNDING');
  });

  it('expires when nothing was funded by lock time + grace', async () => {
    const { id } = await opened(1000);
    await vi.advanceTimersByTimeAsync(1001_000);
    await tick();
    expect(status(id)).toBe('OPENED');
    expect(event(id)?.error).toMatch(/do not fund/);
    await vi.advanceTimersByTimeAsync(REFUND_GRACE_MS);
    await until(() => status(id) === 'EXPIRED');
  });

  it('refunds KAS sent after the invoice expired, within the grace', async () => {
    const { id, lock } = await opened(1000);
    await vi.advanceTimersByTimeAsync(1001_000 + 60_000);
    chain.fund(engine.record(id)!.p2shAddress!, lock);
    await until(() => status(id) === 'FUNDED');
    await vi.advanceTimersByTimeAsync(REFUND_GRACE_MS);
    await until(() => status(id) === 'REFUNDING');
  });

  it('a refund that never lands goes back to FUNDED and is sent again', async () => {
    const { id, lock } = await opened();
    chain.fund(engine.record(id)!.p2shAddress!, lock);
    await until(() => status(id) === 'FUNDED');
    chain.acceptSubmits = false;
    await vi.advanceTimersByTimeAsync(3600_000 + REFUND_GRACE_MS);
    await until(() => status(id) === 'REFUNDING');
    chain.acceptSubmits = true;
    await vi.advanceTimersByTimeAsync(3 * 3600_000 + 4000);
    await until(() => chain.submitted.length > 1);
    expect(engine.record(id)!.events.some((e) => e.message?.includes('never confirmed'))).toBe(true);
    expect(chain.submitted[1]!.txid).toBe(chain.submitted[0]!.txid);
    chain.daa += 150n;
    await until(() => status(id) === 'REFUNDED');
  });
});

describe('resume', () => {
  it('fails interrupted starts and continues live swaps from the saved state', async () => {
    const draft = await engine.quote(makerRef(), { swapType: 'sat2kas', named: { kas: 100 } });
    const id = await engine.startSat2Kas(draft, address());
    chain.daa += 150n;
    await until(() => engine.record(id)!.readyToPayAt !== undefined);
    const preimage = maker.lastInvoice!.preimage;
    engine.stop();
    await engine.flush();

    // A second swap that crashed before the maker answered.
    store.records.push({ ...store.records[0]!, id: 'crashed', status: 'INIT' });

    engine = newEngine();
    await engine.resume();
    expect(status('crashed')).toBe('FAILED');
    await tick();
    expect(event(id)?.status).toBe('waiting_user_payment');
    await engine.submitPreimage(id, preimage);
    await until(() => status(id) === 'COMPLETING');
  });

  it('a kas2sat swap funded while the app was closed is picked up as funded', async () => {
    const draft = await engine.quote(makerRef(), { swapType: 'kas2sat', named: { kas: 100 } });
    const invoice = makeInvoice({
      sats: draft.quote.sat_amount,
      timestamp: Math.floor(Date.now() / 1000),
      expiry: 3600,
    });
    const id = await engine.startKas2Sat(draft, address(), invoice.invoice);
    engine.stop();
    await engine.flush();
    chain.fund(store.records[0]!.p2shAddress!, kasToSompi(draft.quote.kas_amount));
    engine = newEngine();
    await engine.resume();
    await until(() => status(id) === 'FUNDED');
    chain.sweep(store.records[0]!.p2shAddress!);
    await until(() => status(id) === 'COMPLETED');
  });
});
