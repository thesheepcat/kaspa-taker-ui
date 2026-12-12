import { afterEach, describe, expect, it, vi } from 'vitest';
import { OffersNodeDiscovery, onionHostOf, type SocketLike } from '@/core/p2p/offers-node';

const ONION = 'a'.repeat(56) + '.onion';
const KEY = 'ab'.repeat(32);

class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: { id: number; method: string; params: unknown }[] = [];
  closed = false;
  constructor(readonly url: string) {}
  send(data: string) {
    this.sent.push(JSON.parse(data) as { id: number; method: string; params: unknown });
  }
  close() {
    this.closed = true;
  }
  reply(result: unknown) {
    const last = this.sent.at(-1);
    if (!last) throw new Error('nothing sent');
    this.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id: last.id, result }) });
  }
  event(result: unknown) {
    this.onmessage?.({
      data: JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { subscription: 's', result } }),
    });
  }
}

const book = (pubkey = KEY, endpoint = ONION, price = 500) => ({
  maker_pubkey_hex: pubkey,
  swap_endpoint: endpoint,
  satkas_payload: {
    swap_endpoint: endpoint,
    onion: endpoint,
    ts: 1_765_562_000,
    expires_at: 1_765_562_180,
    features: {},
    sat2kas: [{ price, min_amount: 5, max_amount: 50 }],
  },
});

function fake(sockets: FakeSocket[], url: string): FakeSocket {
  const ws = new FakeSocket(url);
  sockets.push(ws);
  return ws;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

async function connected() {
  const sockets: FakeSocket[] = [];
  const d = new OffersNodeDiscovery({
    url: 'ws://127.0.0.1:9470',
    socket: (u) => fake(sockets, u),
  });
  d.start();
  const ws = sockets[0]!;
  ws.onopen?.();
  ws.reply({}); // subscribe
  await tick();
  ws.reply('sub-1'); // subscribeEvents
  await tick();
  return { d, ws, sockets };
}

afterEach(() => vi.useRealTimers());

describe('onionHostOf', () => {
  it('accepts v3 onions on port 80 only', () => {
    expect(onionHostOf(ONION)).toBe(ONION);
    expect(onionHostOf(`http://${ONION}:80/`)).toBe(ONION);
    expect(onionHostOf(`${ONION}:8080`)).toBeNull();
    expect(onionHostOf('swap.example.com')).toBeNull();
    expect(onionHostOf(null)).toBeNull();
  });
});

describe('OffersNodeDiscovery', () => {
  it('subscribes, opens the event stream before reading offers, and lists the books', async () => {
    const { d, ws } = await connected();
    expect(ws.sent.map((m) => m.method)).toEqual(['subscribe', 'subscribeEvents', 'offers']);
    expect(ws.sent.every((m) => JSON.stringify(m.params) === '{"market":"KAS-BTC"}')).toBe(true);
    expect(ws.url).toBe('ws://127.0.0.1:9470');
    ws.reply({ books: [book()] });
    await tick();
    const snap = d.getSnapshot();
    expect(snap.connected).toBe(1);
    expect(snap.error).toBeUndefined();
    expect(snap.makers).toHaveLength(1);
    expect(snap.makers[0]).toMatchObject({ pubkey: KEY, swapEndpoint: ONION, online: true, verified: true });
    expect(snap.makers[0]?.offersRaw).toEqual({ sat2kas: [{ price: 500, min_amount: 5, max_amount: 50 }] });
    expect(d.makerEndpoint(KEY)).toBe(ONION);
  });

  it('applies added, updated and removed events, and reloads after lagged', async () => {
    const { d, ws } = await connected();
    ws.reply({ books: [] });
    await tick();
    ws.event({ kind: 'book_added', book: book() });
    expect(d.getSnapshot().makers).toHaveLength(1);
    ws.event({ kind: 'book_updated', book: book(KEY, ONION, 600) });
    expect(d.getSnapshot().makers[0]?.offersRaw).toEqual({ sat2kas: [{ price: 600, min_amount: 5, max_amount: 50 }] });
    ws.event({ kind: 'book_removed', maker_pubkey_hex: KEY, reason: 'cancelled' });
    expect(d.getSnapshot().makers).toHaveLength(0);
    ws.event({ kind: 'lagged', missed: 3 });
    expect(ws.sent.at(-1)?.method).toBe('offers');
    ws.reply({ books: [book('cd'.repeat(32))] });
    await tick();
    expect(d.getSnapshot().makers.map((m) => m.pubkey)).toEqual(['cd'.repeat(32)]);
  });

  it('keeps makers whose endpoint is not a Tor onion out of swaps', async () => {
    const { d, ws } = await connected();
    ws.reply({ books: [book(KEY, 'swap.example.com')] });
    await tick();
    expect(d.getSnapshot().makers[0]?.swapEndpoint).toBeNull();
  });

  it('ignores malformed books', async () => {
    const { d, ws } = await connected();
    ws.reply({
      books: [
        { maker_pubkey_hex: 'zz', satkas_payload: {} },
        { maker_pubkey_hex: KEY, satkas_payload: { ts: 'x' } },
      ],
    });
    await tick();
    expect(d.getSnapshot().makers).toHaveLength(0);
  });

  it('reports an unreachable node and reconnects with back-off', () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const d = new OffersNodeDiscovery({
      url: 'ws://127.0.0.1:9470',
      socket: (u) => fake(sockets, u),
    });
    d.start();
    sockets[0]!.onclose?.({ code: 1006, reason: '' });
    expect(d.getSnapshot().error).toMatch(/Cannot reach the p2p-offers node/);
    expect(d.getSnapshot().makers).toEqual([]);
    vi.advanceTimersByTime(2_000);
    expect(sockets).toHaveLength(2);
    d.stop();
    expect(d.getSnapshot().running).toBe(false);
  });

  it('reports a JSON-RPC error and drops the connection', async () => {
    const sockets: FakeSocket[] = [];
    const d = new OffersNodeDiscovery({
      url: 'ws://x',
      socket: (u) => fake(sockets, u),
    });
    d.start();
    const ws = sockets[0]!;
    ws.onopen?.();
    ws.onmessage?.({
      data: JSON.stringify({ jsonrpc: '2.0', id: ws.sent[0]!.id, error: { code: -32602, message: 'bad market' } }),
    });
    await tick();
    expect(d.getSnapshot().error).toMatch(/-32602: bad market/);
    expect(ws.closed).toBe(true);
    d.stop();
  });
});
