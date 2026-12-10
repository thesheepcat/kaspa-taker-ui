/** P2P messages (spec §3.4.2): verified parsing of incoming lines and signed outgoing lines. */
import { z } from 'zod';
import { openEnvelope, signEnvelope } from '@/core/protocol/envelope';
import { PeersPayload, ServerGoodbyePayload, ServerHelloPayload } from '@/core/protocol/schemas';

export type IncomingMessage =
  | { type: 'server_hello' | 'server_ping'; pubkey: string; payload: ServerHelloPayload }
  | { type: 'server_goodbye'; pubkey: string; payload: { ts: number } }
  | { type: 'peers'; pubkey: string; payload: z.infer<typeof PeersPayload> }
  | { type: 'get_peers'; pubkey: string }
  | { type: 'client_hello'; pubkey: string };

const INCOMING = ['server_hello', 'server_ping', 'server_goodbye', 'peers', 'get_peers', 'client_hello'] as const;

/** Verifies and decodes one line. Throws for anything unsigned, badly signed, unknown or malformed. */
export function parseLine(line: string): IncomingMessage {
  const env = openEnvelope(line, { type: INCOMING });
  const type = env.type as (typeof INCOMING)[number];
  switch (type) {
    case 'server_hello':
    case 'server_ping':
      return { type, pubkey: env.pubkey, payload: ServerHelloPayload.parse(env.payload) };
    case 'server_goodbye':
      return { type, pubkey: env.pubkey, payload: ServerGoodbyePayload.parse(env.payload) };
    case 'peers':
      return { type, pubkey: env.pubkey, payload: PeersPayload.parse(env.payload) };
    case 'get_peers':
    case 'client_hello':
      return { type, pubkey: env.pubkey };
  }
}

export const clientHello = (privateKey: string) => signEnvelope('client_hello', {}, privateKey);
export const getPeers = (privateKey: string) => signEnvelope('get_peers', {}, privateKey);
/** A taker relays nothing: it answers `get_peers` with an empty list. */
export const emptyPeers = (privateKey: string) => signEnvelope('peers', { peers: {} }, privateKey);

/** The maker HTTP endpoint announced in a hello/ping (satkas `swap_endpoint or onion`), if it is a v3 onion. */
export function swapEndpointOf(payload: ServerHelloPayload): string | null {
  const raw = (payload.swap_endpoint || payload.onion || '').trim().toLowerCase();
  const host = raw.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return /^[a-z2-7]{56}\.onion$/.test(host) ? host : null;
}
