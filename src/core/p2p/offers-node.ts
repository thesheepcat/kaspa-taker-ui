/**
 * Maker discovery through a local p2p-offers node (JSON-RPC 2.0 over WebSocket, no cookie), the alternative to
 * satkas P2P over Tor. Taker flow of the p2p-offers satkas integration guide §4: subscribe to the market, open the
 * event stream, read `offers`, then apply every event. The node checks every book's signature.
 * Framework-free: the WebSocket constructor and the clock are injected.
 */
import { ServerHelloPayload } from '@/core/protocol/schemas';
import type { MakerEntry } from './directory';
import type { DiscoverySnapshot, MakerView } from './discovery';

export const OFFERS_MARKET = 'KAS-BTC';
export const DEFAULT_OFFERS_NODE_URL = 'ws://127.0.0.1:9470';
const RECONNECT_MIN_MS = 2_000;
const RECONNECT_MAX_MS = 60_000;
const CALL_TIMEOUT_MS = 15_000;

/** The subset of the browser WebSocket used here. */
export interface SocketLike {
  onopen: (() => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: ((e: { code: number; reason: string }) => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(): void;
}
export type SocketFactory = (url: string) => SocketLike;

export interface OffersNodeOptions {
  url: string;
  socket?: SocketFactory;
  /** Unix seconds. */
  now?: () => number;
}

/** A book as the node serves it (`offers` result and `book_added` / `book_updated` events). */
interface Book {
  maker_pubkey_hex: string;
  swap_endpoint?: string;
  received_at_ms?: number;
  satkas_payload: unknown;
}

/**
 * The maker's HTTP host, if it is a v3 onion reachable on port 80 (makers are only ever contacted through Tor,
 * and the swap client speaks to `http://<onion>/`).
 */
export function onionHostOf(endpoint: string | null | undefined): string | null {
  const raw = (endpoint ?? '').trim().toLowerCase();
  const m = /^(?:https?:\/\/)?([a-z2-7]{56}\.onion)(?::(\d{1,5}))?\/*$/.exec(raw);
  if (!m?.[1] || (m[2] !== undefined && m[2] !== '80')) return null;
  return m[1];
}

export class OffersNodeDiscovery {
  private readonly url: string;
  private readonly socketFactory: SocketFactory;
  private readonly now: () => number;
  private readonly makers = new Map<string, MakerEntry>();
  private readonly listeners = new Set<() => void>();
  private readonly pending = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>();
  private ws: SocketLike | null = null;
  private nextId = 1;
  private running = false;
  private connected = false;
  private error: string | null = null;
  private retryMs = RECONNECT_MIN_MS;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private snapshot: DiscoverySnapshot;

  constructor(options: OffersNodeOptions) {
    this.url = options.url;
    this.socketFactory = options.socket ?? ((url) => new WebSocket(url) as unknown as SocketLike);
    this.now = options.now ?? (() => Date.now() / 1000);
    this.snapshot = this.buildSnapshot();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): DiscoverySnapshot => this.snapshot;

  start(): void {
    if (this.running) return;
    this.running = true;
    this.open();
  }

  stop(): void {
    this.running = false;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.drop('Stopped');
    this.emit();
  }

  makerEndpoint(pubkey: string): string | null {
    return this.makers.get(pubkey)?.swapEndpoint ?? null;
  }

  private open(): void {
    let ws: SocketLike;
    try {
      ws = this.socketFactory(this.url);
    } catch {
      this.error = `Invalid node URL ${this.url}`;
      this.emit();
      return;
    }
    this.ws = ws;
    ws.onopen = () => void this.sync(ws);
    ws.onmessage = (e) => this.onMessage(e.data);
    ws.onerror = () => undefined; // onclose follows with the details
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.drop(
        e.code === 1006 && !this.connected
          ? `Cannot reach the p2p-offers node at ${this.url} (is it running, with JSON-RPC enabled and this app's origin allowed?)`
          : `Connection to the p2p-offers node closed${e.reason ? `: ${e.reason}` : ''}`,
      );
      this.scheduleReconnect();
    };
  }

  /** Subscribe, open the event stream, then read the current books (§4: events first, so nothing is missed). */
  private async sync(ws: SocketLike): Promise<void> {
    try {
      await this.call(ws, 'subscribe', { market: OFFERS_MARKET });
      await this.call(ws, 'subscribeEvents', { market: OFFERS_MARKET });
      await this.reload(ws);
      this.connected = true;
      this.error = null;
      this.retryMs = RECONNECT_MIN_MS;
      this.emit();
    } catch (e) {
      if (this.ws !== ws) return;
      this.error = `The p2p-offers node refused the request: ${e instanceof Error ? e.message : String(e)}`;
      ws.close();
      this.emit();
    }
  }

  private async reload(ws: SocketLike): Promise<void> {
    const result = (await this.call(ws, 'offers', { market: OFFERS_MARKET })) as { books?: unknown };
    this.makers.clear();
    if (Array.isArray(result?.books)) for (const book of result.books) this.applyBook(book);
    this.emit();
  }

  private call(ws: SocketLike, method: string, params: object): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        fail(new Error(`${method} timed out`));
      }, CALL_TIMEOUT_MS);
      this.pending.set(id, {
        ok: (v) => (clearTimeout(timer), ok(v)),
        fail: (e) => (clearTimeout(timer), fail(e)),
      });
      ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  private onMessage(data: unknown): void {
    let msg: {
      id?: number;
      method?: string;
      result?: unknown;
      error?: { code: number; message: string };
      params?: { result?: unknown };
    };
    try {
      msg = JSON.parse(String(data)) as typeof msg;
    } catch {
      return;
    }
    if (msg.method === 'event') {
      this.onEvent(msg.params?.result);
      return;
    }
    const waiter = msg.id === undefined ? undefined : this.pending.get(msg.id);
    if (!waiter || msg.id === undefined) return;
    this.pending.delete(msg.id);
    if (msg.error) waiter.fail(new Error(`${msg.error.code}: ${msg.error.message}`));
    else waiter.ok(msg.result);
  }

  private onEvent(event: unknown): void {
    if (!event || typeof event !== 'object') return;
    const e = event as { kind?: string; book?: unknown; maker_pubkey_hex?: string };
    switch (e.kind) {
      case 'book_added':
      case 'book_updated':
        this.applyBook(e.book);
        this.emit();
        break;
      case 'book_removed': // cancelled, expired or evicted
        if (e.maker_pubkey_hex && this.makers.delete(e.maker_pubkey_hex.toLowerCase())) this.emit();
        break;
      case 'lagged': // events were missed: read the whole book again
        if (this.ws) this.reload(this.ws).catch(() => this.ws?.close());
        break;
    }
  }

  private applyBook(raw: unknown): void {
    if (!raw || typeof raw !== 'object') return;
    const book = raw as Book;
    const pubkey = String(book.maker_pubkey_hex ?? '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(pubkey)) return;
    const parsed = ServerHelloPayload.safeParse(book.satkas_payload);
    if (!parsed.success) return;
    const payload = parsed.data;
    const offersRaw: Record<string, unknown> = {};
    for (const side of ['sat2kas', 'kas2sat', 'btc2kas', 'kas2btc'] as const) {
      if (payload[side] !== undefined) offersRaw[side] = payload[side];
    }
    const now = this.now();
    const prev = this.makers.get(pubkey);
    this.makers.set(pubkey, {
      pubkey,
      p2pEndpoint: null,
      swapEndpoint: onionHostOf(book.swap_endpoint ?? payload.swap_endpoint ?? payload.onion),
      source: 'gossip',
      verified: true,
      firstSeen: prev?.firstSeen ?? now,
      lastSeen: now,
      lastTs: payload.ts,
      goodbyeTs: null,
      failCount: 0,
      offersRaw,
    });
  }

  private drop(reason: string): void {
    const ws = this.ws;
    this.ws = null;
    this.connected = false;
    this.makers.clear();
    for (const waiter of this.pending.values()) waiter.fail(new Error(reason));
    this.pending.clear();
    if (this.running) this.error ??= reason;
    if (ws) {
      ws.onclose = null;
      ws.onmessage = null;
      ws.onopen = null;
      try {
        ws.close();
      } catch {
        // already closed
      }
    }
    this.emit();
  }

  private scheduleReconnect(): void {
    if (!this.running || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.running) {
        this.error = null;
        this.open();
      }
    }, this.retryMs);
    this.retryMs = Math.min(this.retryMs * 2, RECONNECT_MAX_MS);
  }

  private buildSnapshot(): DiscoverySnapshot {
    // A book stays in the node until it expires or is cancelled, so every book held is a live maker.
    const makers: MakerView[] = [...this.makers.values()]
      .map((m) => ({ ...m, online: true, connected: this.connected }))
      .sort((a, b) => b.lastSeen - a.lastSeen);
    return {
      running: this.running,
      makers,
      connected: this.connected ? 1 : 0,
      connecting: this.running && !this.connected && !this.error ? 1 : 0,
      clockSkewSuspected: false,
      error: this.error ?? undefined,
    };
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const l of this.listeners) l();
  }
}
