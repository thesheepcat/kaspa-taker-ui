/** Timing and limits (spec §4.6). Seconds unless the name says otherwise. */
export const NETWORK = 'mainnet';
export const ADDRESS_PREFIX = 'kaspa';

export const MAX_LN_INVOICE_EXPIRY_S = 3600;
export const MIN_INVOICE_REMAINING_S = 150;
export const DEFAULT_MIN_DAA_CONFIRMATIONS = 150;
/** Default minimum time left on the user's own invoice when it is submitted for kas2sat (decision O2). */
export const DEFAULT_KAS2SAT_MIN_INVOICE_REMAINING_S = 15 * 60;
export const REFUND_GRACE_MS = 180_000;
export const minPayRemainingS = (minDaaConfirmations: number) => Math.max(30, 0.4 * minDaaConfirmations);
/** kas2sat funding deadline shown to the user: invoice expiry minus this margin. */
export const FUNDING_DEADLINE_MARGIN_S = 5 * 60;

export const DUST_LIMIT_SOMPI = 100_000_000n;
export const MAX_FUNDING_PROBE_UTXOS = 3;
export const MAX_SPEND_UTXOS = 10;
export const FALLBACK_FEERATE = 100;

export const BROADCAST_BACKOFF_MS = [1000, 2000, 4000, 8000] as const;
export const BROADCAST_SLOW_RETRY_MS = 60_000;
export const SETTLEMENT_DEADLINE_S = 3 * 3600;
export const CHAIN_POLL_MS = 2000;

/** Quote sanity (satkas `_assert_fees_not_fraud`) and the taker's own LN fee cap (decision O1). */
export const FEE_FRAUD_RATIO = 10;
export const ABSURD_KAS_FEE = 100;
export const ABSURD_SATS_FEE = 100_000_000;
export const LN_FEE_CAP_MIN_SATS = 20;
export const LN_FEE_CAP_RATIO = 0.02;
