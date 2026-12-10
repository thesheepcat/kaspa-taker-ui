/** Statuses (spec §4.8). Record statuses are persisted (satkas DB vocabulary); event statuses drive the UI. */
export const RECORD_STATUSES = [
  'INIT',
  'OPENED',
  'FUNDED',
  'COMPLETING',
  'COMPLETED',
  'REFUNDING',
  'REFUNDED',
  'EXPIRED',
  'FAILED',
] as const;
export type RecordStatus = (typeof RECORD_STATUSES)[number];

/** Runner keeps driving these. */
export const LIVE: ReadonlySet<RecordStatus> = new Set(['OPENED', 'FUNDED', 'COMPLETING', 'REFUNDING']);
/** Our money (KAS in kas2sat, or a paid invoice in sat2kas) is at stake. */
export const COMMITTED: ReadonlySet<RecordStatus> = new Set(['FUNDED', 'COMPLETING', 'REFUNDING']);
export const TERMINAL: ReadonlySet<RecordStatus> = new Set(['COMPLETED', 'REFUNDED', 'EXPIRED', 'FAILED']);

export type EventStatus =
  | 'swap_initialized'
  | 'waiting_funding'
  | 'funded'
  | 'waiting_confirmations'
  | 'ready_to_pay'
  | 'waiting_user_payment'
  | 'monitoring'
  | 'completing'
  | 'completed'
  | 'expired'
  | 'refunding'
  | 'refunded'
  | 'failed';

/** satkas `SwapEvent` fields. */
export interface SwapEvent {
  status: EventStatus;
  /** Sompi seen on the contract. */
  funded?: bigint;
  /** Seconds to the relevant deadline. */
  timeRemaining?: number;
  daaRemaining?: number;
  txid?: string;
  error?: string;
}
