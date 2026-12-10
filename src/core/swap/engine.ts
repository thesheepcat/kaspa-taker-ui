/**
 * Swap engine (spec §4.7): quotes, starts and drives LN ⇄ KAS swaps as the taker. Framework-free; the chain, the
 * makers, persistence and the clock are injected.
 *
 * Each live swap has a runner that calls `step()` every CHAIN_POLL_MS. A step looks at the saved record and the chain
 * and moves the swap forward; the record is saved before every irreversible action (write-ahead), so a restart simply
 * runs the same steps again (resume, §4.7.4).
 */
import { kaspa } from '@/core/wasm';
import type { ChainClient, ChainUtxo } from '@/core/chain/chain-client';
import { localKasFees } from '@/core/chain/mass';
import type { MakerClient } from '@/core/protocol/maker-client';
import type { QuotePayload } from '@/core/protocol/schemas';
import { kasToSompi } from '@/core/units';
import {
  BROADCAST_BACKOFF_MS,
  BROADCAST_SLOW_RETRY_MS,
  CHAIN_POLL_MS,
  FUNDING_DEADLINE_MARGIN_S,
  MAX_FUNDING_PROBE_UTXOS,
  minPayRemainingS,
  NETWORK,
  REFUND_GRACE_MS,
  SETTLEMENT_DEADLINE_S,
} from './constants';
import { assertContractMatches, buildContract, isMainnetAddress, p2pkPubkeyHash, pubkeyHash } from './contract';
import { NodeUnavailable, PreimageInvalid, SwapExpired, SwapRejected } from './errors';
import { assertInvoiceUsable, decodeInvoice } from './invoice';
import {
  assertInitMatchesQuote,
  assertQuoteSane,
  quoteRequestPayload,
  type LnFeeCapRule,
  type QuoteRequest,
} from './quote';
import { withEvent, type SwapRecord } from './record';
import { buildSpend, selectSpendUtxos, type ContractUtxo } from './spend';
import { COMMITTED, LIVE, TERMINAL, type RecordStatus, type SwapEvent } from './status';
import { xOnlyPubkey } from '@/core/protocol/envelope';

export interface RecordStore {
  load(): SwapRecord[];
  save(records: SwapRecord[]): Promise<void>;
}

export interface EngineSettings {
  minDaaConfirmations: number;
  /** Minimum seconds left on the user's invoice when a kas2sat swap starts. */
  kas2satMinInvoiceRemainingS: number;
  lnFeeCap: LnFeeCapRule;
}

export interface EngineDeps {
  chain: ChainClient;
  makerClient(maker: MakerRef): MakerClient;
  store: RecordStore;
  settings(): EngineSettings;
  /** ms */
  now?: () => number;
  /** A fresh random private key (hex). */
  newKey?: () => string;
  /** Diagnostics only. */
  log?: (message: string) => void;
}

export interface MakerRef {
  pubkey: string;
  swapEndpoint: string;
}

/** A checked quote, not yet a swap. The identity key that the maker locked the quote to stays in memory only. */
export interface QuoteDraft {
  maker: MakerRef;
  request: QuoteRequest;
  identityKey: string;
  quote: QuotePayload;
  quoteText: string;
}

export interface EngineSnapshot {
  /** Newest first. */
  records: SwapRecord[];
  events: Record<string, SwapEvent>;
}

const randomKey = () => {
  const kp = kaspa.Keypair.random();
  try {
    return kp.privateKey;
  } finally {
    kp.free();
  }
};

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function backoffMs(attempts: number): number {
  return BROADCAST_BACKOFF_MS[attempts - 1] ?? BROADCAST_SLOW_RETRY_MS;
}

/** The node already has (or has accepted) this exact transaction. */
function alreadyKnown(e: unknown): boolean {
  return /already (in the mempool|accepted|exists)|already spent by transaction .* in the memory pool/i.test(
    message(e),
  );
}

export class SwapEngine {
  private readonly chain: ChainClient;
  private readonly store: RecordStore;
  private readonly deps: EngineDeps;
  readonly now: () => number;
  private readonly newKey: () => string;
  private readonly records = new Map<string, SwapRecord>();
  private readonly events = new Map<string, SwapEvent>();
  private readonly runners = new Map<string, Runner>();
  private readonly listeners = new Set<() => void>();
  private snapshot: EngineSnapshot = { records: [], events: {} };
  private saving: Promise<void> = Promise.resolve();

  constructor(deps: EngineDeps) {
    this.deps = deps;
    this.chain = deps.chain;
    this.store = deps.store;
    this.now = deps.now ?? (() => Date.now());
    this.newKey = deps.newKey ?? randomKey;
    for (const r of deps.store.load()) this.records.set(r.id, r);
    this.rebuild();
  }

  // ---- observable state ----

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): EngineSnapshot => this.snapshot;

  private rebuild() {
    this.snapshot = {
      records: [...this.records.values()].sort((a, b) => b.createdAt - a.createdAt),
      events: Object.fromEntries(this.events),
    };
    for (const l of this.listeners) l();
  }

  record(id: string): SwapRecord | undefined {
    return this.records.get(id);
  }

  settings(): EngineSettings {
    return this.deps.settings();
  }

  log(text: string) {
    this.deps.log?.(text);
  }

  /** Saves a change to a record (and everything else) before resolving. */
  async update(
    id: string,
    patch: Partial<SwapRecord>,
    note?: { status?: SwapEvent['status'] | RecordStatus; message?: string },
  ): Promise<SwapRecord> {
    const prev = this.records.get(id);
    if (!prev) throw new Error(`Unknown swap ${id}`);
    let next: SwapRecord = { ...prev, ...patch, updatedAt: this.now() };
    if (patch.status && patch.status !== prev.status) {
      next = withEvent(next, { status: patch.status, message: note?.message ?? patch.error }, this.now());
    } else if (note?.status) {
      next = withEvent(next, { status: note.status, message: note.message }, this.now());
    }
    this.records.set(id, next);
    this.rebuild();
    const all = [...this.records.values()];
    const run = this.saving.then(() => this.store.save(all));
    this.saving = run.catch(() => undefined);
    await run;
    return next;
  }

  emit(id: string, event: SwapEvent) {
    const prev = this.events.get(id);
    if (prev && JSON.stringify(prev, big) === JSON.stringify(event, big)) return;
    this.events.set(id, event);
    this.rebuild();
  }

  // ---- quote and start ----

  async quote(maker: MakerRef, request: QuoteRequest): Promise<QuoteDraft> {
    const identityKey = this.newKey();
    const client = this.deps.makerClient(maker);
    const { payload: quote, payloadText } = await client.quote(quoteRequestPayload(request), identityKey);
    let local: { kas_spend: number; kas_fund: number } | undefined;
    try {
      const { kasSpend, kasFund } = localKasFees(quote.kas_amount, await this.chain.feerate());
      local = { kas_spend: kasSpend, kas_fund: kasFund };
    } catch {
      local = undefined; // no node: the absolute caps still apply
    }
    assertQuoteSane(request, quote, { now: this.now() / 1000, local, lnFeeCap: this.settings().lnFeeCap });
    return { maker, request, identityKey, quote, quoteText: payloadText };
  }

  private newRecord(draft: QuoteDraft, direction: SwapRecord['direction'], extra: Partial<SwapRecord>): SwapRecord {
    const contractPrivKey = this.newKey();
    const pk = new kaspa.PrivateKey(contractPrivKey);
    const addr = pk.toAddress(NETWORK);
    const contractAddress = addr.toString();
    addr.free();
    pk.free();
    const now = this.now();
    return {
      id: crypto.randomUUID(),
      schema: 1,
      createdAt: now,
      updatedAt: now,
      direction,
      status: 'INIT',
      maker: draft.maker,
      identityPrivKey: draft.identityKey,
      contractPrivKey,
      contractAddress,
      quote: draft.quote,
      quoteText: draft.quoteText,
      kasLockSompi: kasToSompi(draft.quote.kas_amount).toString(),
      satLock: draft.quote.sat_amount,
      price: draft.quote.price,
      invoice: '',
      paymentHash: '',
      timelockMs: 0,
      fundedSeen: false,
      events: [{ at: now, status: 'INIT' }],
      ...extra,
    };
  }

  private async insert(record: SwapRecord) {
    this.records.set(record.id, record);
    await this.update(record.id, {});
  }

  private assertQuoteFresh(draft: QuoteDraft) {
    if ((draft.quote.valid_until ?? 0) * 1000 < this.now()) throw new SwapExpired('The quote has expired; ask again');
  }

  /** LN → KAS. Resolves with the swap id once the maker answered and the contract checks out (status OPENED). */
  async startSat2Kas(draft: QuoteDraft, payoutAddress: string): Promise<string> {
    if (draft.request.swapType !== 'sat2kas') throw new Error('Not a sat2kas quote');
    if (!isMainnetAddress(payoutAddress)) throw new SwapRejected('The payout address is not a Kaspa mainnet address');
    this.assertQuoteFresh(draft);
    const record = this.newRecord(draft, 'sat2kas', { payoutAddress });
    await this.insert(record);
    try {
      const { payload } = await this.deps.makerClient(draft.maker).initSat2Kas(
        {
          swap_type: 'sat2kas',
          receiver_address: record.contractAddress,
          kas_amount: draft.quote.kas_amount,
          sat_amount: draft.quote.sat_amount,
          price: draft.quote.price,
        },
        draft.identityKey,
      );
      assertInitMatchesQuote(draft.quote, payload);
      const invoice = decodeInvoice(payload.ln_invoice);
      assertInvoiceUsable(invoice, {
        now: this.now() / 1000,
        satLock: draft.quote.sat_amount,
        minDaaConfirmations: this.settings().minDaaConfirmations,
      });
      const timelockMs = invoice.expiresAt * 1000;
      const contract = buildContract({
        secretHash: invoice.paymentHash,
        receiverPkh: pubkeyHash(xOnlyPubkey(record.contractPrivKey)),
        senderPkh: p2pkPubkeyHash(payload.sender_address),
        locktimeMs: BigInt(timelockMs),
      });
      assertContractMatches(contract, payload.p2sh_address);
      await this.update(record.id, {
        status: 'OPENED',
        invoice: invoice.invoice,
        paymentHash: invoice.paymentHash,
        timelockMs,
        counterpartyAddress: payload.sender_address,
        contractHex: contract.script,
        p2shAddress: contract.p2shAddress,
      });
    } catch (e) {
      await this.update(record.id, { status: 'FAILED', error: message(e) });
      throw e;
    }
    this.startRunner(record.id);
    return record.id;
  }

  /** Checks the user's invoice for a kas2sat quote, before anything is sent. */
  checkKas2SatInvoice(draft: QuoteDraft, invoiceText: string) {
    const invoice = decodeInvoice(invoiceText);
    assertInvoiceUsable(invoice, {
      now: this.now() / 1000,
      satLock: draft.quote.sat_amount,
      minRemainingS: this.settings().kas2satMinInvoiceRemainingS,
      minDaaConfirmations: this.settings().minDaaConfirmations,
    });
    return invoice;
  }

  /** KAS → LN. Resolves once the contract is verified and saved (OPENED): only then may the user fund it. */
  async startKas2Sat(draft: QuoteDraft, refundAddress: string, invoiceText: string): Promise<string> {
    if (draft.request.swapType !== 'kas2sat') throw new Error('Not a kas2sat quote');
    if (!isMainnetAddress(refundAddress)) throw new SwapRejected('The refund address is not a Kaspa mainnet address');
    this.assertQuoteFresh(draft);
    const invoice = this.checkKas2SatInvoice(draft, invoiceText);
    const timelockMs = invoice.expiresAt * 1000;
    const record = this.newRecord(draft, 'kas2sat', {
      refundAddress,
      invoice: invoice.invoice,
      paymentHash: invoice.paymentHash,
      timelockMs,
    });
    await this.insert(record);
    try {
      const { payload } = await this.deps.makerClient(draft.maker).initKas2Sat(
        {
          swap_type: 'kas2sat',
          sender_address: record.contractAddress,
          ln_invoice: invoice.invoice,
          kas_amount: draft.quote.kas_amount,
          sat_amount: draft.quote.sat_amount,
          price: draft.quote.price,
        },
        draft.identityKey,
      );
      assertInitMatchesQuote(draft.quote, payload);
      const contract = buildContract({
        secretHash: invoice.paymentHash,
        receiverPkh: p2pkPubkeyHash(payload.receiver_address),
        senderPkh: pubkeyHash(xOnlyPubkey(record.contractPrivKey)),
        locktimeMs: BigInt(timelockMs),
      });
      assertContractMatches(contract, payload.p2sh_address);
      await this.update(record.id, {
        status: 'OPENED',
        counterpartyAddress: payload.receiver_address,
        contractHex: contract.script,
        p2shAddress: contract.p2shAddress,
      });
    } catch (e) {
      await this.update(record.id, { status: 'FAILED', error: message(e) });
      throw e;
    }
    this.startRunner(record.id);
    return record.id;
  }

  // ---- user actions ----

  /** sat2kas: the preimage the user's wallet returned after paying. Saved before the redeem starts. */
  async submitPreimage(id: string, preimageText: string): Promise<void> {
    const r = this.records.get(id);
    if (r?.direction !== 'sat2kas') throw new Error('Not a LN → KAS swap');
    const preimage = preimageText.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(preimage)) throw new PreimageInvalid('A preimage is 64 hexadecimal characters');
    if (kaspa.sha256FromBinary(preimage) !== r.paymentHash) {
      throw new PreimageInvalid('This preimage does not belong to the swap invoice');
    }
    if (r.status !== 'OPENED') {
      if (r.secret === preimage) return;
      if (r.status === 'EXPIRED') throw new SwapExpired('Too late: the swap has expired');
      throw new SwapRejected(`The swap is ${r.status.toLowerCase()}`);
    }
    if (this.now() >= r.timelockMs + REFUND_GRACE_MS) {
      throw new SwapExpired('Too late: the maker can now reclaim the contract');
    }
    await this.update(id, { secret: preimage, status: 'FUNDED' }, { message: 'Preimage accepted' });
    this.runners.get(id)?.kick();
  }

  canCancel(id: string): boolean {
    const r = this.records.get(id);
    if (!r || r.status !== 'OPENED') return false;
    return r.direction === 'kas2sat' || !r.secret;
  }

  /** satkas `can_cancel` + `_abandon`: refused once our money may be in the contract (fail safe). */
  async cancel(id: string): Promise<void> {
    const r = this.records.get(id);
    if (!r || !this.canCancel(id)) throw new SwapRejected('This swap can no longer be cancelled');
    if (r.direction === 'kas2sat') {
      let funded: bigint;
      try {
        funded = (await this.contractUtxos(r)).reduce((s, u) => s + u.amount, 0n);
      } catch {
        throw new SwapRejected('Cannot check the contract right now, so the swap keeps running');
      }
      if (funded > 0n) throw new SwapRejected('The contract holds funds: the swap continues until it is refunded');
    }
    this.runners.get(id)?.stop();
    this.runners.delete(id);
    this.events.delete(id);
    await this.update(id, { status: 'EXPIRED', error: 'Cancelled' });
  }

  // ---- runners ----

  /** At vault unlock: interrupted starts fail, live swaps continue. */
  async resume(): Promise<void> {
    for (const r of [...this.records.values()]) {
      if (r.status === 'INIT') {
        await this.update(r.id, { status: 'FAILED', error: 'Interrupted before the maker answered' });
      } else if (LIVE.has(r.status)) {
        this.startRunner(r.id);
      }
    }
  }

  private startRunner(id: string) {
    if (this.runners.has(id)) return;
    const runner = new Runner(this, id);
    this.runners.set(id, runner);
    void runner.run().finally(() => {
      if (this.runners.get(id) === runner) this.runners.delete(id);
    });
  }

  stop() {
    for (const r of this.runners.values()) r.stop();
    this.runners.clear();
  }

  /** Waits until queued saves are written (tests, shutdown). */
  flush(): Promise<void> {
    return this.saving;
  }

  // ---- chain helpers used by runners ----

  async contractUtxos(r: SwapRecord): Promise<ContractUtxo[]> {
    const address = r.p2shAddress!;
    const all = (await this.chain.utxos([address])).get(address) ?? [];
    return all.map(toContractUtxo);
  }

  async utxosAt(address: string): Promise<ChainUtxo[]> {
    return (await this.chain.utxos([address])).get(address) ?? [];
  }

  get chainClient(): ChainClient {
    return this.chain;
  }
}

function toContractUtxo(u: ChainUtxo): ContractUtxo {
  return {
    transactionId: u.transactionId,
    index: u.index,
    amount: u.amount,
    blockDaaScore: u.blockDaaScore,
    script: u.script,
  };
}

const big = (_k: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v);

/** satkas funding probe: dust below min(1 KAS, lock) ignored, at most 3 (largest) UTXOs. */
function fundingOf(utxos: ContractUtxo[], lock: bigint): { funded: bigint; utxos: ContractUtxo[] } {
  const picked = selectSpendUtxos(utxos, lock).slice(0, MAX_FUNDING_PROBE_UTXOS);
  return { funded: picked.reduce((s, u) => s + u.amount, 0n), utxos: picked };
}

const SAT2KAS_EMPTY_IS_OURS_MS = 2 * 60_000;

class Runner {
  private stopped = false;
  private wake: (() => void) | null = null;
  private attempts = 0;
  private nextAttemptAt = 0;
  private emptySince: number | null = null;

  constructor(
    private readonly engine: SwapEngine,
    private readonly id: string,
  ) {}

  stop() {
    this.stopped = true;
    this.wake?.();
  }

  kick() {
    this.wake?.();
  }

  private get r(): SwapRecord {
    return this.engine.record(this.id)!;
  }

  private emit(event: SwapEvent) {
    this.engine.emit(this.id, event);
  }

  async run() {
    while (!this.stopped && !TERMINAL.has(this.r.status)) {
      try {
        await this.step();
      } catch (e) {
        const error = e instanceof NodeUnavailable ? `Kaspa node unavailable: ${message(e)}` : message(e);
        this.engine.log(`swap ${this.id}: ${error}`);
        const prev = this.engine.getSnapshot().events[this.id];
        this.emit({ ...(prev ?? { status: 'monitoring' }), error });
      }
      if (this.stopped || TERMINAL.has(this.r.status)) break;
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, CHAIN_POLL_MS);
        this.wake = () => {
          clearTimeout(t);
          resolve();
        };
      });
      this.wake = null;
    }
    if (TERMINAL.has(this.r.status)) this.emitTerminal();
  }

  private emitTerminal() {
    const r = this.r;
    const status = ({ COMPLETED: 'completed', REFUNDED: 'refunded', EXPIRED: 'expired', FAILED: 'failed' } as const)[
      r.status as 'COMPLETED' | 'REFUNDED' | 'EXPIRED' | 'FAILED'
    ];
    this.emit({ status, txid: r.spendTxid, error: r.error });
  }

  async step() {
    const r = this.r;
    if (r.direction === 'sat2kas') await this.stepSat2Kas(r);
    else await this.stepKas2Sat(r);
  }

  private settings() {
    return this.engine.settings();
  }

  private secondsTo(ms: number) {
    return Math.max(0, Math.floor((ms - this.engine.now()) / 1000));
  }

  // ---- LN → KAS ----

  private async stepSat2Kas(r: SwapRecord) {
    const lock = BigInt(r.kasLockSompi);
    const now = this.engine.now();
    switch (r.status) {
      case 'OPENED': {
        const { funded, utxos } = fundingOf(await this.engine.contractUtxos(r), lock);
        if (funded >= lock && !r.fundedSeen) {
          await this.engine.update(this.id, { fundedSeen: true }, { status: 'funded' });
        }
        if (r.fundedSeen && funded === 0n) {
          await this.engine.update(this.id, {
            status: 'EXPIRED',
            error: 'The maker reclaimed its KAS: the invoice was not paid in time',
          });
          return;
        }
        if (now >= r.timelockMs) {
          if (funded === 0n || now >= r.timelockMs + REFUND_GRACE_MS) {
            await this.engine.update(this.id, { status: 'EXPIRED', error: 'The invoice expired before it was paid' });
            return;
          }
          this.emit({
            status: 'waiting_user_payment',
            funded,
            timeRemaining: this.secondsTo(r.timelockMs + REFUND_GRACE_MS),
            error: 'The invoice has expired. If you paid it before that, paste the preimage now.',
          });
          return;
        }
        if (funded < lock) {
          this.emit({ status: 'waiting_funding', funded, timeRemaining: this.secondsTo(r.timelockMs) });
          return;
        }
        const minDaa = this.settings().minDaaConfirmations;
        const fundedAt = utxos.reduce((m, u) => (u.blockDaaScore > m ? u.blockDaaScore : m), 0n);
        const virtual = await this.engine.chainClient.virtualDaaScore();
        const daaRemaining = Number(fundedAt + BigInt(minDaa) - virtual);
        if (daaRemaining > 0) {
          this.emit({
            status: 'waiting_confirmations',
            funded,
            daaRemaining,
            timeRemaining: this.secondsTo(r.timelockMs),
          });
          return;
        }
        if (!r.readyToPayAt) {
          if ((r.timelockMs - now) / 1000 < minPayRemainingS(minDaa)) {
            this.emit({
              status: 'expired',
              funded,
              timeRemaining: this.secondsTo(r.timelockMs),
              error: 'Too little time is left to pay the invoice safely. Do not pay it.',
            });
            return;
          }
          await this.engine.update(this.id, { readyToPayAt: now }, { status: 'ready_to_pay' });
          this.emit({ status: 'ready_to_pay', funded, timeRemaining: this.secondsTo(r.timelockMs) });
          return;
        }
        this.emit({ status: 'waiting_user_payment', funded, timeRemaining: this.secondsTo(r.timelockMs) });
        return;
      }
      case 'FUNDED':
        await this.spend(r, 'redeem');
        return;
      case 'COMPLETING':
        await this.settle(r);
        return;
      default:
        return;
    }
  }

  // ---- KAS → LN ----

  private async stepKas2Sat(r: SwapRecord) {
    const lock = BigInt(r.kasLockSompi);
    const now = this.engine.now();
    switch (r.status) {
      case 'OPENED': {
        const all = await this.engine.contractUtxos(r);
        const { funded } = fundingOf(all, lock);
        if (funded >= lock) {
          await this.engine.update(this.id, { status: 'FUNDED', fundedSeen: true });
          this.emit({ status: 'funded', funded, timeRemaining: this.secondsTo(r.timelockMs + REFUND_GRACE_MS) });
          return;
        }
        if (now >= r.timelockMs) {
          const any = selectSpendUtxos(all, lock).length > 0;
          if (any) {
            // Partial (or late) funding: ours to refund after the lock time.
            await this.engine.update(
              this.id,
              { status: 'FUNDED' },
              { message: 'Partially or late funded; it will be refunded' },
            );
            return;
          }
          // Spec §4.7.4: keep watching until lock time + grace, so KAS sent late are still refunded.
          if (now >= r.timelockMs + REFUND_GRACE_MS) {
            await this.engine.update(this.id, {
              status: 'EXPIRED',
              error: 'The invoice expired before the contract was funded',
            });
            return;
          }
          this.emit({
            status: 'waiting_funding',
            funded: 0n,
            timeRemaining: 0,
            error: 'The invoice has expired: do not fund the contract now.',
          });
          return;
        }
        this.emit({
          status: 'waiting_funding',
          funded,
          timeRemaining: this.secondsTo(r.timelockMs - FUNDING_DEADLINE_MARGIN_S * 1000),
        });
        return;
      }
      case 'FUNDED': {
        const utxos = selectSpendUtxos(await this.engine.contractUtxos(r), lock);
        const total = utxos.reduce((s, u) => s + u.amount, 0n);
        if (total === 0n) {
          if (r.fundedSeen) {
            await this.engine.update(this.id, { status: 'COMPLETED' }, { message: 'The maker redeemed the contract' });
          } else {
            await this.engine.update(this.id, { status: 'EXPIRED', error: 'The contract is empty' });
          }
          return;
        }
        if (now < r.timelockMs + REFUND_GRACE_MS) {
          this.emit({
            status: 'monitoring',
            funded: total,
            timeRemaining: this.secondsTo(r.timelockMs + REFUND_GRACE_MS),
          });
          return;
        }
        await this.spend(r, 'refund');
        return;
      }
      case 'REFUNDING':
        await this.settle(r);
        return;
      default:
        return;
    }
  }

  // ---- redeem / refund with retry (satkas `broadcast_with_retry`) ----

  private async spend(r: SwapRecord, kind: 'redeem' | 'refund') {
    const lock = BigInt(r.kasLockSompi);
    const utxos = selectSpendUtxos(await this.engine.contractUtxos(r), lock);
    const pending: SwapEvent['status'] = kind === 'redeem' ? 'completing' : 'refunding';
    if (utxos.length === 0) {
      if (kind === 'redeem' && !r.fundedSeen) {
        // Preimage pasted before the maker's funding was seen: wait for it.
        this.emit({ status: 'waiting_funding', funded: 0n, timeRemaining: this.secondsTo(r.timelockMs) });
        return;
      }
      if (r.spendTxid) {
        // Our transaction may have landed while its answer was lost: let the settlement watch decide.
        await this.engine.update(this.id, {
          status: kind === 'redeem' ? 'COMPLETING' : 'REFUNDING',
          settlingSince: this.engine.now(),
        });
        return;
      }
      if (kind === 'redeem') {
        await this.engine.update(this.id, {
          status: 'EXPIRED',
          error: 'Too late: the maker reclaimed the contract before the redeem',
        });
      } else {
        await this.engine.update(this.id, { status: 'COMPLETED' }, { message: 'The maker redeemed the contract' });
      }
      return;
    }
    const now = this.engine.now();
    if (now < this.nextAttemptAt) return;

    let { spendTxid, spendTxJson } = r;
    if (!spendTxJson || !inputsAvailable(spendTxJson, utxos)) {
      const built = buildSpend({
        contract: r.contractHex!,
        utxos,
        privateKey: r.contractPrivKey,
        destination: (kind === 'redeem' ? r.payoutAddress : r.refundAddress)!,
        feerate: await this.engine.chainClient.feerate(),
        path: kind === 'redeem' ? { kind: 'redeem', secret: r.secret! } : { kind: 'refund' },
        locktimeMs: kind === 'refund' ? BigInt(r.timelockMs) : undefined,
      });
      spendTxid = built.txid;
      spendTxJson = built.txJson;
      // Write-ahead: the exact transaction is saved before it leaves.
      await this.engine.update(this.id, { spendTxid, spendTxJson });
    }
    try {
      await this.engine.chainClient.submit(spendTxJson);
    } catch (e) {
      if (!alreadyKnown(e)) {
        this.attempts++;
        this.nextAttemptAt = now + backoffMs(this.attempts);
        this.emit({
          status: kind === 'redeem' ? 'funded' : 'monitoring',
          error: `${kind === 'redeem' ? 'Redeem' : 'Refund'} broadcast failed (${this.attempts}), retrying: ${message(e)}`,
        });
        return;
      }
    }
    this.attempts = 0;
    this.nextAttemptAt = 0;
    await this.engine.update(this.id, {
      status: kind === 'redeem' ? 'COMPLETING' : 'REFUNDING',
      settlingSince: this.engine.now(),
    });
    this.emit({ status: pending, txid: spendTxid });
  }

  // ---- settlement (satkas `_promote_settlement` / `_demote_settlement`) ----

  private async settle(r: SwapRecord) {
    const redeem = r.status === 'COMPLETING';
    const pending: SwapEvent['status'] = redeem ? 'completing' : 'refunding';
    const dest = (redeem ? r.payoutAddress : r.refundAddress)!;
    const minDaa = this.settings().minDaaConfirmations;
    const ours = (await this.engine.utxosAt(dest)).filter((u) => u.transactionId === r.spendTxid);
    const now = this.engine.now();
    if (ours.length > 0) {
      const acceptedAt = ours.reduce((m, u) => (u.blockDaaScore > m ? u.blockDaaScore : m), 0n);
      const virtual = await this.engine.chainClient.virtualDaaScore();
      const daaRemaining = Number(acceptedAt + BigInt(minDaa) - virtual);
      if (daaRemaining <= 0) {
        await this.engine.update(this.id, { status: redeem ? 'COMPLETED' : 'REFUNDED' });
        return;
      }
      this.emit({ status: pending, txid: r.spendTxid, daaRemaining });
      return;
    }

    const contractLeft = selectSpendUtxos(await this.engine.contractUtxos(r), BigInt(r.kasLockSompi));
    if (redeem && contractLeft.length === 0 && now < r.timelockMs) {
      // Before the lock time nobody but us can spend the contract: an empty contract is our redeem, even if the
      // payout output was already moved on by the user's wallet.
      this.emptySince ??= now;
      if (now - this.emptySince >= SAT2KAS_EMPTY_IS_OURS_MS) {
        await this.engine.update(this.id, { status: 'COMPLETED' }, { message: 'Contract spent by our redeem' });
        return;
      }
    } else {
      this.emptySince = null;
    }

    const since = r.settlingSince ?? now;
    if (now - since > SETTLEMENT_DEADLINE_S * 1000) {
      if (contractLeft.length > 0) {
        // The transaction never landed: back to FUNDED, which builds and sends it again.
        await this.engine.update(
          this.id,
          { status: 'FUNDED', spendTxJson: undefined, spendTxid: undefined, settlingSince: undefined },
          { message: 'The transaction never confirmed; sending it again' },
        );
      } else if (redeem) {
        await this.engine.update(this.id, {
          status: 'EXPIRED',
          error: 'The contract was spent, but not by our redeem (the maker reclaimed it)',
        });
      } else {
        await this.engine.update(this.id, { status: 'COMPLETED' }, { message: 'The maker redeemed the contract' });
      }
      return;
    }
    this.emit({ status: pending, txid: r.spendTxid });
  }
}

/** Whether every input of a saved transaction is still an unspent contract output. */
function inputsAvailable(txJson: string, utxos: ContractUtxo[]): boolean {
  try {
    const tx = JSON.parse(txJson) as { inputs: { transactionId: string; index: number }[] };
    const have = new Set(utxos.map((u) => `${u.transactionId}:${u.index}`));
    return tx.inputs.length > 0 && tx.inputs.every((i) => have.has(`${i.transactionId}:${i.index}`));
  } catch {
    return false;
  }
}

/** Our money (a funded contract, or a paid invoice once the preimage is known) is at stake. */
export function isCommitted(r: SwapRecord): boolean {
  return COMMITTED.has(r.status);
}
