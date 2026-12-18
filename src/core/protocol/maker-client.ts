/**
 * Maker HTTP API (spec §3.3) over an injected transport (Electron: Tor session). Every response must be signed by
 * the maker key pinned from P2P.
 */
import { MakerRefusal, SignatureInvalid, TransportError } from '@/core/swap/errors';
import { openEnvelope, signEnvelope } from './envelope';
import {
  InitKas2SatPayload,
  InitSat2KasPayload,
  QuotePayload,
  type InitKas2SatPayload as InitKas2Sat,
  type InitSat2KasPayload as InitSat2Kas,
  type QuotePayload as Quote,
} from './schemas';

export interface MakerTransport {
  post(endpoint: string, body: string): Promise<{ status: number; text: string }>;
}

export interface Signed<T> {
  payload: T;
  /** The signed payload text, as the maker sent it. */
  payloadText: string;
}

export class MakerClient {
  constructor(
    private readonly transport: MakerTransport,
    readonly endpoint: string,
    readonly pubkey: string,
  ) {}

  private async call(type: string, payload: Record<string, unknown>, key: string, retries: number) {
    const body = signEnvelope(type, payload, key);
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      let response: { status: number; text: string };
      try {
        response = await this.transport.post(this.endpoint, body);
      } catch (e) {
        lastError = new TransportError(`Maker unreachable: ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
      if (response.status !== 200) {
        lastError = new TransportError(`Maker answered HTTP ${response.status}`);
        if (response.status === 408 || response.status >= 500) continue;
        throw lastError;
      }
      try {
        return openEnvelope(response.text, { type, pubkey: this.pubkey });
      } catch (e) {
        if (e instanceof SignatureInvalid && !response.text.trimStart().startsWith('{')) {
          // satkas answers a request it cannot read with plain text: a bug on our side, not the maker's.
          throw new MakerRefusal(`The maker could not read the request (${response.text.slice(0, 80)})`);
        }
        throw e;
      }
    }
    throw lastError instanceof Error ? lastError : new TransportError('Maker unreachable');
  }

  /**
   * The maker's current book for one swap type (satkas `price` without `p2p_price`), as the signed payload.
   * Not retried: the caller polls again later.
   */
  async price(swapType: string, identityKey: string): Promise<unknown> {
    const env = await this.call('price', { swap_type: swapType, p2p_price: null }, identityKey, 0);
    return env.payload;
  }

  /** Signed quote, locked by the maker to `identityKey` until `valid_until`. Retried once on transport errors. */
  async quote(payload: Record<string, unknown>, identityKey: string): Promise<Signed<Quote>> {
    const env = await this.call('quote', payload, identityKey, 1);
    return { payload: QuotePayload.parse(env.payload), payloadText: env.payloadText };
  }

  /** Never retried automatically: the maker acts on it (and funds, for sat2kas). */
  async initSat2Kas(payload: Record<string, unknown>, identityKey: string): Promise<Signed<InitSat2Kas>> {
    const env = await this.call('init_swap', payload, identityKey, 0);
    return { payload: InitSat2KasPayload.parse(env.payload), payloadText: env.payloadText };
  }

  async initKas2Sat(payload: Record<string, unknown>, identityKey: string): Promise<Signed<InitKas2Sat>> {
    const env = await this.call('init_swap', payload, identityKey, 0);
    return { payload: InitKas2SatPayload.parse(env.payload), payloadText: env.payloadText };
  }
}
