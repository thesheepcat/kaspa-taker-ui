/** Persistent swap record (spec §5.4), stored in the vault. */
import type { QuotePayload, SwapType } from '@/core/protocol/schemas';
import { RECORD_STATUSES, type EventStatus, type RecordStatus } from './status';

export interface SwapEventLog {
  /** ms */
  at: number;
  status: EventStatus | RecordStatus;
  message?: string;
}

export interface SwapRecord {
  id: string;
  schema: 1;
  createdAt: number;
  updatedAt: number;
  direction: SwapType;
  status: RecordStatus;
  maker: { pubkey: string; swapEndpoint: string };
  /** Signs quote / init_swap; the maker locked the quote to its pubkey. */
  identityPrivKey: string;
  /** Our key in the HTLC (receiver for sat2kas, sender for kas2sat). */
  contractPrivKey: string;
  contractAddress: string;
  quote: QuotePayload;
  /** The signed quote payload text, exactly as the maker sent it. */
  quoteText: string;
  kasLockSompi: string;
  satLock: number;
  price: number;
  invoice: string;
  paymentHash: string;
  timelockMs: number;
  counterpartyAddress?: string;
  contractHex?: string;
  p2shAddress?: string;
  payoutAddress?: string;
  refundAddress?: string;
  /** sat2kas preimage (hex), saved before the redeem. */
  secret?: string;
  /** sat2kas: when the invoice was first shown as payable (ms). */
  readyToPayAt?: number;
  fundedSeen: boolean;
  spendTxid?: string;
  /** Safe-JSON of the spend transaction, saved before it is broadcast. */
  spendTxJson?: string;
  /** When COMPLETING / REFUNDING started (ms), for the settlement deadline. */
  settlingSince?: number;
  events: SwapEventLog[];
  error?: string;
}

export const MAX_EVENTS = 200;

export function isSwapRecord(value: unknown): value is SwapRecord {
  if (!value || typeof value !== 'object') return false;
  const r = value as Partial<SwapRecord>;
  return (
    r.schema === 1 &&
    typeof r.id === 'string' &&
    (r.direction === 'sat2kas' || r.direction === 'kas2sat') &&
    RECORD_STATUSES.includes(r.status as RecordStatus)
  );
}

export function withEvent(record: SwapRecord, entry: Omit<SwapEventLog, 'at'>, at = Date.now()): SwapRecord {
  const events = [...record.events, { ...entry, at }].slice(-MAX_EVENTS);
  return { ...record, events, updatedAt: at };
}
