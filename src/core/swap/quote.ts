/**
 * Quote sanity (spec §4.4): ports of satkas `_expected_locks`, `_assert_quote_sane`, `_assert_fees_not_fraud` and
 * `_assert_init_matches_quote`, LN directions only. Arithmetic is on doubles, exactly as Python does it.
 */
import type { QuoteFees, QuotePayload, SwapType } from '@/core/protocol/schemas';
import { ABSURD_KAS_FEE, ABSURD_SATS_FEE, FEE_FRAUD_RATIO, LN_FEE_CAP_MIN_SATS, LN_FEE_CAP_RATIO } from './constants';
import { SwapRejected } from './errors';

export interface Fees {
  kas_spend: number;
  btc_spend: number;
  ln_fee: number;
  kas_fund: number;
  btc_fund: number;
}

/** What the user named: exactly one of the two amounts. */
export type Named = { kas: number; sat?: undefined } | { sat: number; kas?: undefined };

export interface QuoteRequest {
  swapType: SwapType;
  named: Named;
}

/** The signed `quote` request payload; key order is the order we sign. */
export function quoteRequestPayload(req: QuoteRequest): Record<string, unknown> {
  return {
    swap_type: req.swapType,
    kas_amount: req.named.kas ?? null,
    sat_amount: req.named.sat ?? null,
  };
}

/** satkas `_expected_locks` (same identities as `Maker.quote`). Returns null when the amounts make no sense. */
export function expectedLocks(swapType: SwapType, named: Named, price: number, fees: Fees): [number, number] | null {
  if (!price) return null;
  let kasLock: number;
  let satLock: number;
  if (swapType === 'kas2sat' && named.kas !== undefined) {
    kasLock = named.kas;
    const kasNet = kasLock - fees.kas_spend;
    if (kasNet <= 0) return null;
    satLock = Math.floor(kasNet * price) - fees.ln_fee;
  } else if (swapType === 'kas2sat' && named.sat !== undefined) {
    satLock = named.sat;
    const kasNet = (satLock + fees.ln_fee) / price;
    kasLock = Math.ceil((kasNet + fees.kas_spend) * 1e8) / 1e8;
  } else if (swapType === 'sat2kas' && named.sat !== undefined) {
    satLock = named.sat;
    kasLock = Math.floor((satLock / price) * 1e8) / 1e8 - fees.kas_fund;
  } else if (swapType === 'sat2kas' && named.kas !== undefined) {
    kasLock = named.kas + fees.kas_spend;
    satLock = Math.ceil((kasLock + fees.kas_fund) * price) + fees.ln_fee;
  } else {
    return null;
  }
  if (kasLock <= 0 || satLock <= 0) return null;
  return [kasLock, satLock];
}

export function feesOf(fee: QuoteFees | null | undefined, fallback: Partial<Fees> = {}): Fees {
  const pick = (k: keyof Fees) => (fee ? (fee[k] ?? 0) : (fallback[k] ?? 0)) || 0;
  return {
    kas_spend: pick('kas_spend'),
    btc_spend: pick('btc_spend'),
    ln_fee: pick('ln_fee'),
    kas_fund: pick('kas_fund'),
    btc_fund: pick('btc_fund'),
  };
}

export interface LnFeeCapRule {
  minSats: number;
  ratio: number;
}

export const DEFAULT_LN_FEE_CAP: LnFeeCapRule = { minSats: LN_FEE_CAP_MIN_SATS, ratio: LN_FEE_CAP_RATIO };

/** The taker's cap on the maker's LN routing fee, which it cannot estimate itself (decision O1). */
export function lnFeeCap(satLock: number, rule: LnFeeCapRule = DEFAULT_LN_FEE_CAP): number {
  return Math.max(rule.minSats, rule.ratio * satLock);
}

/** satkas `_assert_fees_not_fraud`, plus the LN fee cap. `local` holds our own estimates where we have them. */
export function assertFeesNotFraud(
  maker: Fees,
  local: Partial<Fees>,
  satLock: number,
  capRule: LnFeeCapRule = DEFAULT_LN_FEE_CAP,
): void {
  const kasKeys = ['kas_spend', 'kas_fund'] as const;
  const satKeys = ['btc_spend', 'btc_fund', 'ln_fee'] as const;
  for (const key of [...kasKeys, ...satKeys]) {
    const makerV = maker[key];
    const localV = local[key] ?? 0;
    const cap = (kasKeys as readonly string[]).includes(key) ? ABSURD_KAS_FEE : ABSURD_SATS_FEE;
    if (makerV < 0 || makerV > cap) throw new SwapRejected(`Maker ${key} is absurd: ${makerV}`);
    if (localV > 0 && makerV > localV * FEE_FRAUD_RATIO) {
      throw new SwapRejected(`Maker ${key} ${makerV} is far above the local estimate ${localV}`);
    }
  }
  const cap = lnFeeCap(satLock, capRule);
  if (maker.ln_fee > cap) {
    throw new SwapRejected(`Maker LN fee ${maker.ln_fee} sats is above the ${Math.floor(cap)} sats cap`);
  }
}

export interface QuoteCheckContext {
  /** Unix seconds. */
  now: number;
  /** Our KAS fee estimates at the current fee rate, in KAS (from `localKasFees`). */
  local?: { kas_spend: number; kas_fund: number };
  lnFeeCap?: LnFeeCapRule;
}

/** Port of `_resolve_quote` + `_assert_quote_sane` for a quote we requested. Returns the fees used. */
export function assertQuoteSane(req: QuoteRequest, quote: QuotePayload, ctx: QuoteCheckContext): Fees {
  if (quote.valid_until == null) throw new SwapRejected('Quote has no validity');
  if (quote.valid_until < ctx.now) throw new SwapRejected('Quote expired');
  const kasLock = quote.kas_amount;
  const satLock = quote.sat_amount;
  if (!(kasLock > 0) || !(satLock > 0)) throw new SwapRejected('Quoted lock is not positive');
  if (!Number.isInteger(satLock)) throw new SwapRejected('Quoted sat amount is not whole');

  const local: Partial<Fees> = ctx.local ?? {};
  if (quote.fee) assertFeesNotFraud(feesOf(quote.fee), local, satLock, ctx.lnFeeCap);
  const fees = feesOf(quote.fee, local);

  // Recover the named amount from the lock, as satkas does.
  let named: Named;
  if (req.named.kas !== undefined) {
    named = { kas: req.swapType === 'sat2kas' ? kasLock - fees.kas_spend : kasLock };
  } else {
    named = { sat: satLock };
  }
  const expected = expectedLocks(req.swapType, named, quote.price, fees);
  if (!expected) throw new SwapRejected('Could not recompute locks from rate and fees');
  const [expectedKas, expectedSat] = expected;
  if (Math.abs(expectedKas - kasLock) > 1e-8) {
    throw new SwapRejected(`KAS lock mismatch, ours: ${expectedKas}, quoted: ${kasLock}`);
  }
  if (Math.abs(expectedSat - satLock) > 1) {
    throw new SwapRejected(`Sat lock mismatch, ours: ${expectedSat}, quoted: ${satLock}`);
  }
  // The quote must answer what we asked.
  if (req.named.kas !== undefined && Math.abs(named.kas! - req.named.kas) > 1e-8) {
    throw new SwapRejected('Quote is for a different KAS amount');
  }
  if (req.named.sat !== undefined && Math.abs(satLock - req.named.sat) > 1) {
    throw new SwapRejected('Quote is for a different sat amount');
  }
  return fees;
}

/** satkas `_assert_init_matches_quote`. */
export function assertInitMatchesQuote(
  quote: Pick<QuotePayload, 'kas_amount' | 'sat_amount'>,
  init: { kas_amount: number; sat_amount: number },
): void {
  if (Math.abs(init.kas_amount - quote.kas_amount) > 1e-8) {
    throw new SwapRejected(`KAS amount mismatch, ours: ${quote.kas_amount}, maker: ${init.kas_amount}`);
  }
  if (Math.abs(init.sat_amount - quote.sat_amount) > 1) {
    throw new SwapRejected(`Sat amount mismatch, ours: ${quote.sat_amount}, maker: ${init.sat_amount}`);
  }
}
