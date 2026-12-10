/** zod schemas for signed payloads. Used only after the signature check (spec §3.2). */
import { z } from 'zod';

export const SwapType = z.enum(['sat2kas', 'kas2sat']);
export type SwapType = z.infer<typeof SwapType>;

const amount = z.number().finite();
const fee = z.number().finite().nullish();

export const QuoteFees = z.object({
  kas_spend: fee,
  btc_spend: fee,
  ln_fee: fee,
  kas_fund: fee,
  btc_fund: fee,
});
export type QuoteFees = z.infer<typeof QuoteFees>;

export const QuotePayload = z.object({
  type: z.literal('swap_quote'),
  kas_amount: amount,
  sat_amount: amount,
  price: z.number().finite().positive(),
  p2p_price: z.number().finite().nullish(),
  fee: QuoteFees.nullish(),
  implied_kas: z.number().finite().nullish(),
  valid_until: z.number().int().nullish(),
});
export type QuotePayload = z.infer<typeof QuotePayload>;

const address = z.string().min(1).max(200);
const hex = z
  .string()
  .regex(/^[0-9a-f]*$/i)
  .max(4000);

export const InitSat2KasPayload = z.object({
  sender_address: address,
  ln_invoice: z.string().min(1).max(2000),
  kas_amount: amount,
  sat_amount: amount,
  p2sh_address: address,
  contract: hex.optional(),
});
export type InitSat2KasPayload = z.infer<typeof InitSat2KasPayload>;

export const InitKas2SatPayload = z.object({
  receiver_address: address,
  kas_amount: amount,
  sat_amount: amount,
  p2sh_address: address,
  contract: hex.optional(),
});
export type InitKas2SatPayload = z.infer<typeof InitKas2SatPayload>;

const onionEndpoint = z.string().regex(/^[a-z2-7]{56}\.onion:\d{1,5}$/);
const offer = z.unknown();

/** `server_hello` / `server_ping`. The offer arrays are kept raw for the future market book. */
export const ServerHelloPayload = z.object({
  p2p_endpoint: onionEndpoint.nullish(),
  /** Often unset; satkas then uses `onion` (`swap_endpoint or onion`). */
  swap_endpoint: z.string().max(200).nullish(),
  onion: z.string().max(200).nullish(),
  ts: z.number().finite(),
  features: z.unknown().optional(),
  sat2kas: z.array(offer).optional(),
  kas2sat: z.array(offer).optional(),
  btc2kas: z.array(offer).optional(),
  kas2btc: z.array(offer).optional(),
});
export type ServerHelloPayload = z.infer<typeof ServerHelloPayload>;

export const ServerGoodbyePayload = z.object({ ts: z.number().finite() });

export const PeersPayload = z.object({
  peers: z.record(z.string().regex(/^[0-9a-f]{64}$/), onionEndpoint),
});
