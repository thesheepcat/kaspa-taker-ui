/**
 * Maker discovery through a local p2p-market-discovery node (JSON-RPC 2.0 over WebSocket, no cookie), the
 * alternative to satkas P2P over Tor. The network carries only presence: which makers are ONLINE, the swap directions
 * they serve and their swap endpoint (satkas-integration guide §4). Prices are not on the network: like satkas
 * `DiscoveryTakerNode`, a poller asks every online maker for its book at its swap endpoint every 30 s.
 * Framework-free: the WebSocket constructor, the price fetcher and the clock are injected.
 */
import type { SwapType } from '@/core/protocol/schemas';
import type { MakerEntry } from './directory';
import type { DiscoverySnapshot, MakerView } from './discovery';
import type { OfferTier } from './offers';

export const DEFAULT_OFFERS_NODE_URL = 'ws://127.0.0.1:9470';
const RECONNECT_MIN_MS = 2_000;
const RECONNECT_MAX_MS = 60_000;
const CALL_TIMEOUT_MS = 15_000;
export const POLL_MS = 30_000;
export const QUOTE_TIMEOUT_MS = 15_000;
const QUOTE_CONCURRENCY = 8;

/** Taker-side direction (from_asset → to_asset) ↔ satkas swap type (satkas `SWAP_TYPE_DIRECTION`), LN swaps only. */
const DIRECTION_SWAP_TYPE: Record<string, SwapType> = { 'LN>KAS': 'sat2kas', 'KAS>LN': 'kas2sat' };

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

/** Asks a maker for its book for one swap type; null when it has none or does not answer usably. */
export type PriceFetcher = (pubkey: string, endpoint: string, swapType: SwapType) => Promise<OfferTier[] | null>;

export interface OffersNodeOptions {
  url: string;
  fetchPrices: PriceFetcher;
  socket?: SocketFactory;
  /** Unix seconds. */
  now?: () => number;
  pollMs?: number;
}

/** An online maker as the node serves it (`onlineMakers` result and `maker_online` / `maker_updated` events). */
interface OnlineMaker {
  maker_pubkey_hex: string;
  received_at_ms?: number;
  created_at_ms?: number;
  directions?: { from_asset?: string; to_asset?: string }[];
  swap_endpoint?: string;
}

interface Tracked {
  entry: MakerEntry;
  directions: SwapType[];
  prices: 'pending' | 'ok' | 'unavailable';
}

/**
 * The maker's HTTP host, if it is a v3 onion reachable on port 80 (satkas `swap_endpoint()`: the swap client speaks
 * to `http://<onion>/`). Clearnet endpoints are unusable too: makers are only ever contacted through Tor.
 */
export function onionHostOf(endpoint: string | null | undefined): string | null {
  const raw = (endpoint ?? '').trim().toLowerCase();
  const m = /^(?:https?:\/\/)?([a-z2-7]{56}\.onion)(?::(\d{1,5}))?\/*$/.exec(raw);
  if (!m?.[1] || (m[2] !== undefined && m[2] !== '80')) return null;
  return m[1];
}

/** Runs `tasks` with at most `limit` in flight. */
async function pool(tasks: (() => Promise<void>)[], limit: number): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) await tasks[next++]?.();
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
}

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(new Error('timed out')), ms);
    p.then(
      (v) => (clearTimeout(timer), ok(v)),
      (e: unknown) => (clearTimeout(timer), fail(e instanceof Error ? e : new Error(String(e)))),
    );
  });

export class OffersNodeDiscovery {
  private readonly url: string;
  private readonly socketFactory: SocketFactory;
  private readonly fetchPrices: PriceFetcher;
  private readonly now: () => number;
  private readonly pollMs: number;
  private readonly makers = new Map<string, Tracked>();
  private readonly listeners = new Set<() => void>();
  private readonly pending = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>();
  private ws: SocketLike | null = null;
  private nextId = 1;
  private running = false;
  private connected = false;
  private error: string | null = null;
  private retryMs = RECONNECT_MIN_MS;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private snapshot: DiscoverySnapshot;

  constructor(options: OffersNodeOptions) {
    this.url = options.url;
    this.fetchPrices = options.fetchPrices;
    this.socketFactory = options.socket ?? ((url) => new WebSocket(url) as unknown as SocketLike);
    this.now = options.now ?? (() => Date.now() / 1000);
    this.pollMs = options.pollMs ?? POLL_MS;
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
    this.pollTimer = setInterval(() => void this.pollAll(), this.pollMs);
  }

  stop(): void {
    this.running = false;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.retryTimer = null;
    this.pollTimer = null;
    this.drop('Stopped');
    this.emit();
  }

  makerEndpoint(pubkey: string): string | null {
    return this.makers.get(pubkey)?.entry.swapEndpoint ?? null;
  }

  /** One price round over every online maker (satkas `poll_loop`); rounds never overlap. */
  async pollAll(): Promise<void> {
    if (this.polling || !this.connected) return;
    this.polling = true;
    try {
      await pool(
        [...this.makers.keys()].map((pubkey) => () => this.quoteMaker(pubkey)),
        QUOTE_CONCURRENCY,
      );
    } finally {
      this.polling = false;
    }
  }

  /** Fetches one book per direction and replaces the maker's tiers (satkas `quote_maker`). */
  private async quoteMaker(pubkey: string): Promise<void> {
    const tracked = this.makers.get(pubkey);
    const endpoint = tracked?.entry.swapEndpoint;
    if (!tracked || !endpoint) {
      if (tracked && tracked.prices !== 'unavailable') {
        tracked.prices = 'unavailable';
        this.emit();
      }
      return;
    }
    const offersRaw: Record<string, unknown> = {};
    for (const side of tracked.directions) {
      const tiers = await withTimeout(this.fetchPrices(pubkey, endpoint, side), QUOTE_TIMEOUT_MS).catch(() => null);
      if (tiers?.length) offersRaw[side] = tiers;
    }
    const current = this.makers.get(pubkey);
    if (!current) return; // went offline while we were asking
    const ok = Object.keys(offersRaw).length > 0;
    // Like satkas: each round replaces the book; a direction that did not answer has no offers until the next one.
    current.entry = { ...current.entry, offersRaw };
    current.prices = ok ? 'ok' : 'unavailable';
    this.emit();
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
          ? `Cannot reach the discovery node at ${this.url} (is it running, with JSON-RPC enabled and this app's origin allowed?)`
          : `Connection to the discovery node closed${e.reason ? `: ${e.reason}` : ''}`,
      );
      this.scheduleReconnect();
    };
  }

  /** Open the event stream, then read the online makers (§4: events first, so nothing is missed). */
  private async sync(ws: SocketLike): Promise<void> {
    try {
      await this.call(ws, 'subscribeEvents', {});
      await this.reload(ws);
      this.connected = true;
      this.error = null;
      this.retryMs = RECONNECT_MIN_MS;
      this.emit();
      void this.pollAll();
    } catch (e) {
      if (this.ws !== ws) return;
      this.error = `The discovery node refused the request: ${e instanceof Error ? e.message : String(e)}`;
      this.emit();
      ws.close();
    }
  }

  private async reload(ws: SocketLike): Promise<void> {
    const result = (await this.call(ws, 'onlineMakers', {})) as { makers?: unknown };
    const live = new Set<string>();
    if (Array.isArray(result?.makers)) {
      for (const m of result.makers) {
        const key = this.applyOnline(m);
        if (key) live.add(key);
      }
    }
    for (const key of [...this.makers.keys()]) if (!live.has(key)) this.makers.delete(key);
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
    const e = event as { kind?: string; maker?: unknown; maker_pubkey_hex?: string };
    switch (e.kind) {
      case 'maker_online':
      case 'maker_updated': {
        const key = this.applyOnline(e.maker);
        this.emit();
        // A maker seen for the first time gets its prices now rather than at the next round.
        if (key && e.kind === 'maker_online' && this.makers.get(key)?.prices === 'pending') void this.quoteMaker(key);
        break;
      }
      case 'maker_offline': // announced, expired, evicted (or no_longer_matches on a filtered stream)
        if (e.maker_pubkey_hex && this.makers.delete(e.maker_pubkey_hex.toLowerCase())) this.emit();
        break;
      case 'lagged': // events were missed: read the whole list again
        if (this.ws) this.reload(this.ws).catch(() => this.ws?.close());
        break;
    }
  }

  /** Records a maker's presence; returns its key when it serves an LN direction. */
  private applyOnline(raw: unknown): string | null {
    if (!raw || typeof raw !== 'object') return null;
    const m = raw as OnlineMaker;
    const pubkey = String(m.maker_pubkey_hex ?? '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(pubkey)) return null;
    const directions = [
      ...new Set(
        (Array.isArray(m.directions) ? m.directions : []).flatMap((d) => {
          const t = DIRECTION_SWAP_TYPE[`${d?.from_asset ?? ''}>${d?.to_asset ?? ''}`];
          return t ? [t] : [];
        }),
      ),
    ];
    if (directions.length === 0) {
      // Not an LN maker (or it dropped its LN directions): nothing to swap with here.
      this.makers.delete(pubkey);
      return null;
    }
    const now = this.now();
    const prev = this.makers.get(pubkey);
    const swapEndpoint = onionHostOf(m.swap_endpoint);
    // Keep the tiers already fetched for the directions the maker still serves.
    const kept: Record<string, unknown> = {};
    for (const d of directions) if (prev?.entry.offersRaw?.[d] !== undefined) kept[d] = prev.entry.offersRaw[d];
    this.makers.set(pubkey, {
      directions,
      prices: prev && prev.entry.swapEndpoint === swapEndpoint ? prev.prices : 'pending',
      entry: {
        pubkey,
        p2pEndpoint: null,
        swapEndpoint,
        source: 'gossip',
        verified: true,
        firstSeen: prev?.entry.firstSeen ?? now,
        lastSeen: now,
        lastTs: (m.created_at_ms ?? now * 1000) / 1000,
        goodbyeTs: null,
        failCount: 0,
        offersRaw: kept,
      },
    });
    return pubkey;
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
    // The node lists a maker only while its announcement is live, so every maker held is online.
    const makers: MakerView[] = [...this.makers.values()]
      .map(({ entry, directions, prices }) => ({
        ...entry,
        online: true,
        connected: this.connected,
        directions,
        prices,
      }))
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
