/** bolt11 invoice decoding and the swap rules on it (spec §4.3, satkas `decode_ln_invoice`). */
import { decode } from 'light-bolt11-decoder';
import { InvoiceInvalid } from './errors';
import { MAX_LN_INVOICE_EXPIRY_S, MIN_INVOICE_REMAINING_S } from './constants';

export interface DecodedInvoice {
  invoice: string;
  paymentHash: string;
  /** Creation time, Unix seconds. */
  timestamp: number;
  /** Relative expiry in seconds (3600 when the tag is absent). */
  expiry: number;
  /** Absolute expiry, Unix seconds. */
  expiresAt: number;
  /** Whole satoshis, or null for an amount-less invoice. */
  amountSat: number | null;
}

const DEFAULT_EXPIRY_S = 3600;

/** Decodes a mainnet (`lnbc`) invoice. Accepts an optional `lightning:` prefix and surrounding whitespace. */
export function decodeInvoice(text: string): DecodedInvoice {
  const invoice = text
    .trim()
    .replace(/^lightning:/i, '')
    .toLowerCase();
  if (!invoice.startsWith('lnbc')) throw new InvoiceInvalid('Not a Bitcoin mainnet Lightning invoice');
  let decoded;
  try {
    decoded = decode(invoice);
  } catch (e) {
    throw new InvoiceInvalid(`Cannot decode invoice: ${e instanceof Error ? e.message : String(e)}`);
  }
  const section = <N extends string>(name: N) => decoded.sections.find((s) => s.name === name);
  const network = section('coin_network');
  // `lnbcrt` (regtest) also starts with "lnbc".
  if (!network || !('letters' in network) || network.letters !== 'bc') {
    throw new InvoiceInvalid('Not a Bitcoin mainnet Lightning invoice');
  }
  const hash = section('payment_hash');
  const timestamp = section('timestamp');
  const expiry = section('expiry');
  const amount = section('amount');
  if (!hash || !('value' in hash) || typeof hash.value !== 'string' || !/^[0-9a-f]{64}$/.test(hash.value)) {
    throw new InvoiceInvalid('Invoice has no payment hash');
  }
  if (!timestamp || !('value' in timestamp) || typeof timestamp.value !== 'number') {
    throw new InvoiceInvalid('Invoice has no timestamp');
  }
  const exp = expiry && 'value' in expiry && typeof expiry.value === 'number' ? expiry.value : DEFAULT_EXPIRY_S;
  let amountSat: number | null = null;
  if (amount && 'value' in amount && typeof amount.value === 'string') {
    const msat = BigInt(amount.value);
    if (msat % 1000n !== 0n) throw new InvoiceInvalid('Invoice amount is not a whole number of satoshis');
    amountSat = Number(msat / 1000n);
  }
  return {
    invoice,
    paymentHash: hash.value,
    timestamp: timestamp.value,
    expiry: exp,
    expiresAt: timestamp.value + exp,
    amountSat,
  };
}

export interface InvoiceRules {
  /** Unix seconds. */
  now: number;
  /** The quoted sat lock; the invoice amount must match it within 1 sat. */
  satLock: number;
  /** Minimum seconds left before expiry (≥ 150; kas2sat uses the 15-minute setting). */
  minRemainingS?: number;
  minDaaConfirmations?: number;
}

/** satkas rules: amount = sat lock (±1), expiry ≤ now + 3600 s, and at least max(150 s, min DAA, minRemaining) left. */
export function assertInvoiceUsable(inv: DecodedInvoice, rules: InvoiceRules): void {
  if (inv.amountSat === null) throw new InvoiceInvalid('Invoice has no amount');
  if (Math.abs(inv.amountSat - rules.satLock) > 1) {
    throw new InvoiceInvalid(`Invoice is for ${inv.amountSat} sats, the swap needs ${rules.satLock}`);
  }
  if (inv.expiresAt > rules.now + MAX_LN_INVOICE_EXPIRY_S) {
    throw new InvoiceInvalid('Invoice expires more than 60 minutes from now');
  }
  const minimum = Math.max(MIN_INVOICE_REMAINING_S, rules.minDaaConfirmations ?? 0, rules.minRemainingS ?? 0);
  if (inv.expiresAt - rules.now < minimum) {
    throw new InvoiceInvalid(`Invoice expires in less than ${Math.ceil(minimum / 60)} minutes`);
  }
}
