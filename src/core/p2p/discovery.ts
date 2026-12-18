/**
 * Maker discovery over satkas P2P (spec §3.4), port of `TakerNode` + `Node.status_check`, taker side only.
 * Framework-free: the transport (Electron pipe through Tor), the clock and persistence are injected.
 */
import { kaspa } from '@/core/wasm';
import { xOnlyPubkey } from '@/core/protocol/envelope';
import { Directory, isOnline, type MakerEntry } from './directory';
import type { SwapType } from '@/core/protocol/schemas';
import type { ServerHelloPayload } from '@/core/protocol/schemas';
import { clientHello, emptyPeers, getPeers, parseLine, swapEndpointOf, type IncomingMessage } from './messages';

export type TransportEvent =
  | { id: number; kind: 'open' }
  | { id: number; kind: 'line'; line: string }
  | { id: number; kind: 'closed'; error?: string };

/** Same shape as `window.taker.p2p`. */
export interface P2PTransport {
  open(endpoint: string): Promise<number>;
  send(id: number, line: string): Promise<void>;
  close(id: number): Promise<void>;
  onEvent(listener: (event: TransportEvent) => void): () => void;
}

export interface DiscoveryOptions {
  transport: P2PTransport;
  seeds: string[];
  directory?: Directory;
  /** Called (debounced) with the serialized directory after changes. */
  persist?: (text: string) => void;
  /** Unix seconds. */
  now?: () => number;
  /** P2P identity; ephemeral per app session when omitted. */
  identityKey?: string;
  serverLimit?: number;
}

export interface MakerView extends MakerEntry {
  online: boolean;
  connected: boolean;
  /** Swap types the maker announced (p2p-market-discovery); satkas P2P makers carry them in `offersRaw`. */
  directions?: SwapType[];
  /** Whether prices were fetched from the maker (p2p-market-discovery only: the network carries none). */
  prices?: 'pending' | 'ok' | 'unavailable';
}

export interface DiscoverySnapshot {
  running: boolean;
  makers: MakerView[];
  /** Makers we hold a live connection to. */
  connected: number;
  /** Dials in progress. */
  connecting: number;
  /** Only stale hellos/pings arrive: the system clock is probably wrong (the 60 s rule depends on it). */
  clockSkewSuspected: boolean;
  /** Why makers cannot be listed right now (p2p-market-discovery node unreachable or refusing). */
  error?: string;
}

interface Connection {
  endpoint: string;
  isSeed: boolean;
  open: boolean;
  /** Set once the peer said a valid `server_hello`. */
  pubkey: string | null;
}

export const TICK_MS = 30_000;
const STATUS_REFRESH_MS = 15_000;
const PERSIST_DEBOUNCE_MS = 2_000;
const FRESH_S = 60;
const PEERS_QUERY_INTERVAL_S = 3600;
const BACKOFF_MIN_S = 5;
const BACKOFF_MAX_S = 300;
const MAX_DIRECTORY = 200;
const STALE_ALARM = 3;
const ONION_ENDPOINT = /^[a-z2-7]{56}\.onion:\d{1,5}$/;

export class Discovery {
  private readonly transport: P2PTransport;
  private readonly directory: Directory;
  private readonly now: () => number;
  private readonly key: string;
  private readonly ownPubkey: string;
  private readonly serverLimit: number;
  private readonly persistFn?: (text: string) => void;
  private seeds: string[];

  private readonly conns = new Map<number, Connection>();
  /** Events for ids whose `open()` has not resolved yet. */
  private readonly early = new Map<number, TransportEvent[]>();
  private readonly backoff = new Map<string, { until: number; delay: number }>();
  private pendingDials = 0;
  private lastPeersQuery = Number.NEGATIVE_INFINITY;
  private staleInARow = 0;
  private running = false;
  private unsubscribe: (() => void) | null = null;
  private timers: ReturnType<typeof setInterval>[] = [];
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();
  private snapshot: DiscoverySnapshot;

  constructor(options: DiscoveryOptions) {
    this.transport = options.transport;
    this.seeds = options.seeds.filter((s) => ONION_ENDPOINT.test(s));
    this.directory = options.directory ?? new Directory();
    this.persistFn = options.persist;
    this.now = options.now ?? (() => Date.now() / 1000);
    this.serverLimit = options.serverLimit ?? 3;
    if (options.identityKey) {
      this.key = options.identityKey;
    } else {
      const kp = kaspa.Keypair.random();
      this.key = kp.privateKey;
      kp.free();
    }
    this.ownPubkey = xOnlyPubkey(this.key);
    this.snapshot = this.buildSnapshot();
  }

  // ---- public API (useSyncExternalStore-compatible) ----

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): DiscoverySnapshot => this.snapshot;

  start(): void {
    if (this.running) return;
    this.running = true;
    this.unsubscribe = this.transport.onEvent((e) => this.onEvent(e));
    this.timers = [setInterval(() => this.tick(), TICK_MS), setInterval(() => this.emit(), STATUS_REFRESH_MS)];
    this.tick();
    this.emit();
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const id of this.conns.keys()) void this.transport.close(id).catch(() => undefined);
    this.conns.clear();
    this.early.clear();
    this.flushPersist();
    this.emit();
  }

  setSeeds(seeds: string[]): void {
    this.seeds = seeds.filter((s) => ONION_ENDPOINT.test(s));
  }

  /** Drops every connection and dials again (e.g. after the Tor settings changed). */
  reconnect(): void {
    for (const id of this.conns.keys()) void this.transport.close(id).catch(() => undefined);
    this.backoff.clear();
    if (this.running) this.tick();
  }

  /** The maker's pinned swap endpoint, only for a key that announced it in a valid hello/ping. */
  makerEndpoint(pubkey: string): string | null {
    const m = this.directory.get(pubkey);
    return m?.verified ? m.swapEndpoint : null;
  }

  // ---- connection management (satkas `status_check`) ----

  tick(): void {
    if (!this.running) return;
    const identified = new Set([...this.conns.values()].flatMap((c) => (c.pubkey ? [c.pubkey] : [])));
    const busyEndpoints = new Set([...this.conns.values()].map((c) => c.endpoint));
    const now = this.now();
    let opened = 0;

    for (const m of this.directory.dialCandidates()) {
      if (identified.size + this.pendingDials + opened >= this.serverLimit) break;
      if (identified.has(m.pubkey) || m.pubkey === this.ownPubkey) continue;
      const endpoint = m.p2pEndpoint!;
      if (busyEndpoints.has(endpoint) || this.inBackoff(endpoint, now)) continue;
      busyEndpoints.add(endpoint);
      opened++;
      void this.dial(endpoint, false);
    }
    if (identified.size === 0 && opened === 0) {
      for (const seed of this.seeds) {
        if (busyEndpoints.has(seed) || this.inBackoff(seed, now)) continue;
        busyEndpoints.add(seed);
        void this.dial(seed, true);
      }
    }
    this.maybeQueryPeers(now);
    this.emit();
  }

  private inBackoff(endpoint: string, now: number): boolean {
    const b = this.backoff.get(endpoint);
    return b !== undefined && b.until > now;
  }

  private noteFailure(endpoint: string): void {
    const prev = this.backoff.get(endpoint);
    const delay = prev ? Math.min(prev.delay * 2, BACKOFF_MAX_S) : BACKOFF_MIN_S;
    this.backoff.set(endpoint, { until: this.now() + delay, delay });
    for (const m of this.directory.all()) {
      if (m.p2pEndpoint === endpoint) this.directory.put({ ...m, failCount: m.failCount + 1 });
    }
    this.schedulePersist();
  }

  private async dial(endpoint: string, isSeed: boolean): Promise<void> {
    this.pendingDials++;
    this.emit();
    let id: number;
    try {
      id = await this.transport.open(endpoint);
    } catch {
      this.pendingDials--;
      this.noteFailure(endpoint);
      this.emit();
      return;
    }
    this.pendingDials--;
    if (!this.running) {
      void this.transport.close(id).catch(() => undefined);
      return;
    }
    this.conns.set(id, { endpoint, isSeed, open: false, pubkey: null });
    const queued = this.early.get(id);
    this.early.delete(id);
    for (const e of queued ?? []) this.onEvent(e);
    this.emit();
  }

  private onEvent(e: TransportEvent): void {
    const conn = this.conns.get(e.id);
    if (!conn) {
      // Possibly an event for a dial whose open() has not resolved yet.
      if (this.pendingDials > 0) {
        const list = this.early.get(e.id) ?? [];
        list.push(e);
        this.early.set(e.id, list);
      }
      return;
    }
    switch (e.kind) {
      case 'open':
        conn.open = true;
        void this.transport.send(e.id, clientHello(this.key)).catch(() => undefined);
        break;
      case 'line':
        this.onLine(e.id, conn, e.line);
        break;
      case 'closed':
        this.conns.delete(e.id);
        if (!conn.pubkey) this.noteFailure(conn.endpoint);
        else this.backoff.set(conn.endpoint, { until: this.now() + BACKOFF_MIN_S, delay: BACKOFF_MIN_S });
        break;
    }
    this.emit();
  }

  private maybeQueryPeers(now: number): void {
    if (now < this.lastPeersQuery + PEERS_QUERY_INTERVAL_S) return;
    if (this.directory.size >= this.serverLimit + 2) return;
    const targets = [...this.conns.entries()].filter(([, c]) => c.pubkey);
    if (targets.length === 0) return;
    const line = getPeers(this.key);
    for (const [id] of targets) void this.transport.send(id, line).catch(() => undefined);
    this.lastPeersQuery = now;
  }

  // ---- messages (satkas `TakerNode.handle_incoming_message`) ----

  private onLine(id: number, conn: Connection, line: string): void {
    let msg: IncomingMessage;
    try {
      msg = parseLine(line);
    } catch {
      return; // unsigned, badly signed or malformed: ignored, like satkas
    }
    if (msg.pubkey === this.ownPubkey) return;
    const now = this.now();
    switch (msg.type) {
      case 'server_hello':
      case 'server_ping': {
        if (msg.payload.ts < now - FRESH_S) {
          this.staleInARow++;
          return;
        }
        const existing = this.directory.get(msg.pubkey);
        if (msg.type === 'server_ping' && existing?.verified && msg.payload.ts <= existing.lastTs) return;
        this.staleInARow = 0;
        if (msg.type === 'server_hello') {
          const dup = [...this.conns.entries()].find(([otherId, c]) => otherId !== id && c.pubkey === msg.pubkey);
          if (dup) {
            void this.transport.close(id).catch(() => undefined);
            return;
          }
          conn.pubkey = msg.pubkey;
          this.backoff.delete(conn.endpoint);
        }
        this.upsertVerified(msg.pubkey, msg.payload, now, msg.type === 'server_hello' ? conn : null);
        break;
      }
      case 'server_goodbye': {
        if (msg.payload.ts < now - FRESH_S) return;
        const m = this.directory.get(msg.pubkey);
        if (!m?.verified || msg.payload.ts < m.lastTs) return;
        this.directory.put({ ...m, goodbyeTs: msg.payload.ts });
        this.schedulePersist();
        break;
      }
      case 'peers':
        this.acceptPeers(msg.payload.peers, now);
        break;
      case 'get_peers':
        void this.transport.send(id, emptyPeers(this.key)).catch(() => undefined);
        break;
      case 'client_hello':
        break;
    }
  }

  private upsertVerified(pubkey: string, payload: ServerHelloPayload, now: number, helloConn: Connection | null): void {
    const prev = this.directory.get(pubkey);
    const p2pEndpoint =
      payload.p2p_endpoint && ONION_ENDPOINT.test(payload.p2p_endpoint)
        ? payload.p2p_endpoint
        : (helloConn?.endpoint ?? prev?.p2pEndpoint ?? null);
    const offersRaw: Record<string, unknown> = {};
    for (const side of ['sat2kas', 'kas2sat', 'btc2kas', 'kas2btc'] as const) {
      if (payload[side] !== undefined) offersRaw[side] = payload[side];
    }
    this.directory.put({
      pubkey,
      p2pEndpoint,
      swapEndpoint: swapEndpointOf(payload),
      source: prev?.source ?? (helloConn?.isSeed ? 'seed' : 'gossip'),
      verified: true,
      firstSeen: prev?.firstSeen ?? now,
      lastSeen: now,
      lastTs: payload.ts,
      goodbyeTs: null,
      failCount: helloConn ? 0 : (prev?.failCount ?? 0),
      offersRaw,
    });
    this.prune();
    this.schedulePersist();
  }

  /** Gossiped peers are dial candidates only; they never overwrite what a maker signed about itself. */
  private acceptPeers(peers: Record<string, string>, now: number): void {
    for (const [pubkey, endpoint] of Object.entries(peers)) {
      if (pubkey === this.ownPubkey || !ONION_ENDPOINT.test(endpoint)) continue;
      const prev = this.directory.get(pubkey);
      if (prev?.verified) continue;
      if (prev?.p2pEndpoint) continue;
      this.directory.put({
        pubkey,
        p2pEndpoint: endpoint,
        swapEndpoint: null,
        source: 'gossip',
        verified: false,
        firstSeen: prev?.firstSeen ?? now,
        lastSeen: 0,
        lastTs: 0,
        goodbyeTs: null,
        failCount: prev?.failCount ?? 0,
        offersRaw: null,
      });
    }
    this.prune();
    this.schedulePersist();
  }

  /** Bounds the directory: unverified, never-seen and least recently seen entries go first. */
  private prune(): void {
    const all = this.directory.all();
    if (all.length <= MAX_DIRECTORY) return;
    const keep = new Set(
      all
        .sort((a, b) => Number(b.verified) - Number(a.verified) || b.lastSeen - a.lastSeen)
        .slice(0, MAX_DIRECTORY)
        .map((m) => m.pubkey),
    );
    this.directory.retain((m) => keep.has(m.pubkey));
  }

  // ---- persistence and snapshots ----

  private schedulePersist(): void {
    if (!this.persistFn || this.persistTimer) return;
    this.persistTimer = setTimeout(() => this.flushPersist(), PERSIST_DEBOUNCE_MS);
  }

  private flushPersist(): void {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = null;
    this.persistFn?.(this.directory.serialize());
  }

  private buildSnapshot(): DiscoverySnapshot {
    const now = this.now();
    const connectedKeys = new Set([...this.conns.values()].flatMap((c) => (c.pubkey ? [c.pubkey] : [])));
    const makers = this.directory
      .all()
      .filter((m) => m.verified)
      .map((m) => ({ ...m, online: isOnline(m, now), connected: connectedKeys.has(m.pubkey) }))
      .sort((a, b) => Number(b.online) - Number(a.online) || b.lastSeen - a.lastSeen);
    return {
      running: this.running,
      makers,
      connected: connectedKeys.size,
      connecting: this.pendingDials + [...this.conns.values()].filter((c) => !c.pubkey).length,
      clockSkewSuspected: this.staleInARow >= STALE_ALARM,
    };
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const l of this.listeners) l();
  }
}
