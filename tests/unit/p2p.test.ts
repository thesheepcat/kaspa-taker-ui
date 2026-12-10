import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { kaspa } from '@/core/wasm';
import { signEnvelope, xOnlyPubkey } from '@/core/protocol/envelope';
import { parseLine, swapEndpointOf } from '@/core/p2p/messages';
import { Directory } from '@/core/p2p/directory';
import { Discovery, TICK_MS, type P2PTransport, type TransportEvent } from '@/core/p2p/discovery';

const liveLines = readFileSync(new URL('../fixtures/live/p2p.jsonl', import.meta.url), 'utf8')
  .trim()
  .split('\n');

describe('P2P messages from live makers', () => {
  it('every captured line verifies and decodes', () => {
    const types = liveLines.map((l) => parseLine(l).type);
    expect(types[0]).toBe('server_hello');
    expect(types).toContain('peers');
    expect(types).toContain('server_ping');
    const hello = parseLine(liveLines[0]!);
    if (hello.type !== 'server_hello') throw new Error('expected hello');
    expect(swapEndpointOf(hello.payload)).toMatch(/^exlg6u.*\.onion$/);
  });
  it('relayed pings are signed by their origin maker', () => {
    const signers = new Set(liveLines.map((l) => parseLine(l).pubkey));
    expect(signers.size).toBe(3);
  });
  it('a tampered line is rejected', () => {
    expect(() => parseLine(liveLines[0]!.replace('"min_amount": 1,', '"min_amount": 2,'))).toThrow();
  });
});

// ---- fake network ----

const onion = (c: string) => `${c.repeat(56)}.onion`;

class FakeMaker {
  readonly key: string;
  readonly pubkey: string;
  constructor(
    readonly p2p: string,
    readonly swap: string,
  ) {
    const kp = kaspa.Keypair.random();
    this.key = kp.privateKey;
    kp.free();
    this.pubkey = xOnlyPubkey(this.key);
  }
  payload(ts: number) {
    return { p2p_endpoint: this.p2p, swap_endpoint: this.swap, onion: this.swap, ts, features: {}, sat2kas: [] };
  }
  hello(ts: number) {
    return signEnvelope('server_hello', this.payload(ts), this.key);
  }
  ping(ts: number) {
    return signEnvelope('server_ping', this.payload(ts), this.key);
  }
  goodbye(ts: number) {
    return signEnvelope('server_goodbye', { ts }, this.key);
  }
}

class FakeTransport implements P2PTransport {
  next = 1;
  listener: ((e: TransportEvent) => void) | null = null;
  opened: string[] = [];
  sent: { id: number; line: string }[] = [];
  byId = new Map<number, string>();
  makers = new Map<string, FakeMaker>();
  unreachable = new Set<string>();
  clock = { now: 1_800_000_000 };

  open(endpoint: string) {
    this.opened.push(endpoint);
    const id = this.next++;
    this.byId.set(id, endpoint);
    queueMicrotask(() => {
      if (this.unreachable.has(endpoint)) this.emit({ id, kind: 'closed', error: 'unreachable' });
      else this.emit({ id, kind: 'open' });
    });
    return Promise.resolve(id);
  }
  send(id: number, line: string) {
    this.sent.push({ id, line });
    const type = (JSON.parse(line) as { type: string }).type;
    const maker = this.makers.get(this.byId.get(id)!);
    if (type === 'client_hello' && maker) queueMicrotask(() => this.line(id, maker.hello(this.clock.now)));
    return Promise.resolve();
  }
  close(id: number) {
    queueMicrotask(() => this.emit({ id, kind: 'closed' }));
    return Promise.resolve();
  }
  onEvent(l: (e: TransportEvent) => void) {
    this.listener = l;
    return () => {
      this.listener = null;
    };
  }
  emit(e: TransportEvent) {
    this.listener?.(e);
  }
  line(id: number, line: string) {
    this.emit({ id, kind: 'line', line });
  }
  idOf(endpoint: string) {
    return [...this.byId.entries()].find(([, e]) => e === endpoint)![0];
  }
}

describe('Discovery', () => {
  const seedA = new FakeMaker(`${onion('a')}:48888`, onion('a'));
  const seedB = new FakeMaker(`${onion('b')}:48889`, onion('b'));
  let t: FakeTransport;
  let d: Discovery;
  let persisted: string | null;

  const settle = () => vi.advanceTimersByTimeAsync(0);

  beforeEach(() => {
    vi.useFakeTimers();
    t = new FakeTransport();
    t.makers.set(seedA.p2p, seedA);
    t.makers.set(seedB.p2p, seedB);
    persisted = null;
    d = new Discovery({
      transport: t,
      seeds: [seedA.p2p, seedB.p2p],
      now: () => t.clock.now,
      persist: (text) => (persisted = text),
    });
  });
  afterEach(() => {
    d.stop();
    vi.useRealTimers();
  });

  it('bootstraps from the seeds and lists the makers that said hello', async () => {
    d.start();
    await settle();
    expect(t.opened.sort()).toEqual([seedA.p2p, seedB.p2p].sort());
    const snap = d.getSnapshot();
    expect(snap.connected).toBe(2);
    expect(snap.makers.map((m) => m.pubkey).sort()).toEqual([seedA.pubkey, seedB.pubkey].sort());
    expect(snap.makers.every((m) => m.online && m.connected && m.source === 'seed')).toBe(true);
    expect(d.makerEndpoint(seedA.pubkey)).toBe(seedA.swap);
    await vi.advanceTimersByTimeAsync(2500);
    expect(Directory.parse(persisted).size).toBe(2);
  });

  it('ignores stale hellos and warns about the clock after repeated ones', async () => {
    // Makers stamp hellos with t.clock.now; this node's clock runs 2 minutes ahead.
    const ahead = new Discovery({ transport: t, seeds: [seedA.p2p], now: () => t.clock.now + 120 });
    ahead.start();
    await settle();
    expect(ahead.getSnapshot().makers).toHaveLength(0);
    const id = t.idOf(seedA.p2p);
    t.line(id, seedA.ping(t.clock.now));
    t.line(id, seedA.ping(t.clock.now + 1));
    expect(ahead.getSnapshot().clockSkewSuspected).toBe(true);
    ahead.stop();
  });

  it('accepts relayed pings from other makers, newer timestamps only, and goodbyes', async () => {
    d.start();
    await settle();
    const relayed = new FakeMaker(`${onion('c')}:48890`, onion('c'));
    const id = t.idOf(seedA.p2p);
    t.line(id, relayed.ping(t.clock.now));
    let m = d.getSnapshot().makers.find((x) => x.pubkey === relayed.pubkey)!;
    expect(m.source).toBe('gossip');
    expect(m.online).toBe(true);
    expect(m.connected).toBe(false);

    t.line(id, relayed.goodbye(t.clock.now - 5)); // older than its last ping: ignored
    expect(d.getSnapshot().makers.find((x) => x.pubkey === relayed.pubkey)!.online).toBe(true);
    t.line(id, relayed.goodbye(t.clock.now));
    m = d.getSnapshot().makers.find((x) => x.pubkey === relayed.pubkey)!;
    expect(m.online).toBe(false);
    t.line(id, relayed.ping(t.clock.now)); // same ts as before: replay, ignored
    expect(d.getSnapshot().makers.find((x) => x.pubkey === relayed.pubkey)!.online).toBe(false);
    t.clock.now += 1;
    t.line(id, relayed.ping(t.clock.now));
    expect(d.getSnapshot().makers.find((x) => x.pubkey === relayed.pubkey)!.online).toBe(true);
  });

  it('marks makers offline after 5 minutes without a ping', async () => {
    d.start();
    await settle();
    t.clock.now += 301;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(d.getSnapshot().makers.every((m) => !m.online)).toBe(true);
  });

  it('keeps gossiped peers as unlisted dial candidates and never lets gossip redirect a known maker', async () => {
    const gossiped = new FakeMaker(`${onion('d')}:5000`, onion('d'));
    t.makers.set(gossiped.p2p, gossiped);
    const limited = new Discovery({ transport: t, seeds: [seedA.p2p], now: () => t.clock.now, serverLimit: 3 });
    limited.start();
    await settle();
    const id = t.idOf(seedA.p2p);
    const peers = signEnvelope(
      'peers',
      { peers: { [gossiped.pubkey]: gossiped.p2p, [seedA.pubkey]: `${onion('e')}:1` } },
      seedA.key,
    );
    t.line(id, peers);
    expect(limited.getSnapshot().makers.map((m) => m.pubkey)).toEqual([seedA.pubkey]);
    expect(limited.makerEndpoint(gossiped.pubkey)).toBeNull();
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(t.opened).toContain(gossiped.p2p);
    expect(t.opened).not.toContain(`${onion('e')}:1`);
    expect(limited.getSnapshot().makers.map((m) => m.pubkey)).toContain(gossiped.pubkey);
    limited.stop();
  });

  it('asks for peers when the directory is small, and answers get_peers with nothing', async () => {
    d.start();
    await settle();
    await vi.advanceTimersByTimeAsync(TICK_MS);
    const types = t.sent.map((s) => (JSON.parse(s.line) as { type: string }).type);
    expect(types.filter((x) => x === 'get_peers').length).toBeGreaterThan(0);
    const id = t.idOf(seedA.p2p);
    t.line(id, signEnvelope('get_peers', {}, seedA.key));
    const reply = JSON.parse(t.sent.at(-1)!.line) as { type: string; payload: unknown };
    expect(reply).toMatchObject({ type: 'peers', payload: { peers: {} } });
  });

  it('counts failed dials and backs off', async () => {
    t.unreachable.add(seedA.p2p);
    t.makers.delete(seedB.p2p);
    t.unreachable.add(seedB.p2p);
    d.start();
    await settle();
    expect(d.getSnapshot().connected).toBe(0);
    const before = t.opened.length;
    await vi.advanceTimersByTimeAsync(TICK_MS); // clock not moved: still in the 5 s backoff
    expect(t.opened.length).toBe(before);
    t.clock.now += 6;
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(t.opened.length).toBe(before + 2);
    t.clock.now += 6; // second failure doubled the backoff to 10 s
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(t.opened.length).toBe(before + 2);
    t.unreachable.clear();
    t.makers.set(seedB.p2p, seedB);
    t.clock.now += 6;
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(d.getSnapshot().connected).toBe(2);
  });

  it('ignores unsigned and badly signed lines', async () => {
    d.start();
    await settle();
    const id = t.idOf(seedA.p2p);
    const before = d.getSnapshot().makers.length;
    t.line(id, '{"type":"server_ping","payload":{}}');
    t.line(id, new FakeMaker(`${onion('f')}:1`, onion('f')).ping(t.clock.now).replace('"ts":', '"ts":1'));
    expect(d.getSnapshot().makers.length).toBe(before);
  });
});
