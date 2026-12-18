import { afterEach, describe, expect, it, vi } from 'vitest';
import { OffersNodeDiscovery, onionHostOf, type PriceFetcher, type SocketLike } from '@/core/p2p/offers-node';
import { tiersFromPriceReply, type OfferTier } from '@/core/p2p/offers';

const ONION = 'a'.repeat(56) + '.onion';
const KEY = 'ab'.repeat(32);
const KEY2 = 'cd'.repeat(32);
const TIERS: OfferTier[] = [{ price: 500, min_amount: 5, max_amount: 50 }];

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

function fake(sockets: FakeSocket[], url: string): FakeSocket {
  const ws = new FakeSocket(url);
  sockets.push(ws);
  return ws;
}

const maker = (pubkey = KEY, endpoint = `http://${ONION}`, directions = [['LN', 'KAS']]) => ({
  maker_pubkey_hex: pubkey,
  key_type: 'SECP256K1_SCHNORR',
  created_at_ms: 1_765_562_000_000,
  received_at_ms: 1_765_562_000_012,
  directions: directions.map(([from_asset, to_asset]) => ({ from_asset, to_asset })),
  swap_endpoint: endpoint,
  features: [],
  trust_proofs: [],
});

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

async function connected(fetchPrices: PriceFetcher = () => Promise.resolve(TIERS)) {
  const sockets: FakeSocket[] = [];
  const fetcher = vi.fn(fetchPrices);
  const d = new OffersNodeDiscovery({
    url: 'ws://127.0.0.1:9470',
    socket: (u) => fake(sockets, u),
    fetchPrices: fetcher,
    pollMs: 1_000_000,
  });
  d.start();
  const ws = sockets[0]!;
  ws.onopen?.();
  ws.reply('sub-1'); // subscribeEvents
  await flush();
  return { d, ws, sockets, fetcher };
}

afterEach(() => vi.useRealTimers());

describe('onionHostOf', () => {
  it('accepts v3 onions on port 80 only', () => {
    expect(onionHostOf(ONION)).toBe(ONION);
    expect(onionHostOf(`http://${ONION}:80/`)).toBe(ONION);
    expect(onionHostOf(`http://${ONION}:8080`)).toBeNull();
    expect(onionHostOf('swap.example.com')).toBeNull();
    expect(onionHostOf(null)).toBeNull();
  });
});

describe('tiersFromPriceReply', () => {
  it('reads the whole book and a single level, dropping malformed ones', () => {
    expect(tiersFromPriceReply({ offers: { '520': [520.4, 60, 200], '500': [500.1, 5, 50], bad: [1, 9, 2] } })).toEqual(
      [
        { price: 500.1, min_amount: 5, max_amount: 50 },
        { price: 520.4, min_amount: 60, max_amount: 200 },
      ],
    );
    expect(tiersFromPriceReply({ price: [500, 5, 50] })).toEqual([{ price: 500, min_amount: 5, max_amount: 50 }]);
    expect(tiersFromPriceReply({ price: null })).toBeNull();
    expect(tiersFromPriceReply(null)).toBeNull();
  });
});

describe('OffersNodeDiscovery', () => {
  it('opens the event stream before reading the online makers, then fetches their prices', async () => {
    const { d, ws, fetcher } = await connected();
    expect(ws.sent.map((m) => m.method)).toEqual(['subscribeEvents', 'onlineMakers']);
    expect(ws.sent.every((m) => JSON.stringify(m.params) === '{}')).toBe(true);
    ws.reply({
      makers: [
        maker(KEY, `http://${ONION}`, [
          ['LN', 'KAS'],
          ['KAS', 'LN'],
          ['KAS', 'BTC'],
        ]),
      ],
    });
    await flush();
    expect(fetcher.mock.calls.map((c) => c.slice(1))).toEqual([
      [ONION, 'sat2kas'],
      [ONION, 'kas2sat'],
    ]);
    const m = d.getSnapshot().makers[0];
    expect(m).toMatchObject({ pubkey: KEY, swapEndpoint: ONION, online: true, prices: 'ok' });
    expect(m?.directions).toEqual(['sat2kas', 'kas2sat']);
    expect(m?.offersRaw).toEqual({ sat2kas: TIERS, kas2sat: TIERS });
    expect(d.makerEndpoint(KEY)).toBe(ONION);
  });

  it('applies online, updated and offline events, and reloads after lagged', async () => {
    const { d, ws, fetcher } = await connected();
    ws.reply({ makers: [] });
    await flush();
    ws.event({ kind: 'maker_online', maker: maker() });
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(1); // a new maker is asked at once
    expect(d.getSnapshot().makers[0]?.prices).toBe('ok');
    ws.event({ kind: 'maker_updated', maker: maker(KEY, `http://${ONION}`, [['KAS', 'LN']]) });
    expect(d.getSnapshot().makers[0]?.directions).toEqual(['kas2sat']);
    expect(d.getSnapshot().makers[0]?.offersRaw).toEqual({}); // the dropped direction's tiers go too
    ws.event({ kind: 'maker_offline', maker_pubkey_hex: KEY, reason: 'announced' });
    expect(d.getSnapshot().makers).toHaveLength(0);
    ws.event({ kind: 'lagged', missed: 3 });
    expect(ws.sent.at(-1)?.method).toBe('onlineMakers');
    ws.reply({ makers: [maker(KEY2)] });
    await flush();
    expect(d.getSnapshot().makers.map((m) => m.pubkey)).toEqual([KEY2]);
  });

  it('ignores makers without an LN direction and malformed entries', async () => {
    const { d, ws } = await connected();
    ws.reply({
      makers: [maker(KEY, `http://${ONION}`, [['KAS', 'BTC']]), { maker_pubkey_hex: 'zz' }, null],
    });
    await flush();
    expect(d.getSnapshot().makers).toHaveLength(0);
  });

  it('marks prices unavailable when the maker does not answer or has no Tor address', async () => {
    const { d, ws } = await connected(() => Promise.reject(new Error('unreachable')));
    ws.reply({ makers: [maker(KEY), maker(KEY2, 'swap.example.com')] });
    await flush();
    const byKey = new Map(d.getSnapshot().makers.map((m) => [m.pubkey, m]));
    expect(byKey.get(KEY)).toMatchObject({ prices: 'unavailable', swapEndpoint: ONION });
    expect(byKey.get(KEY2)).toMatchObject({ prices: 'unavailable', swapEndpoint: null });
  });

  it('polls every maker on every round', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const fetcher = vi.fn<PriceFetcher>(() => Promise.resolve(TIERS));
    const d = new OffersNodeDiscovery({
      url: 'ws://x',
      socket: (u) => fake(sockets, u),
      fetchPrices: fetcher,
      pollMs: 30_000,
    });
    d.start();
    const ws = sockets[0]!;
    ws.onopen?.();
    ws.reply('sub');
    await vi.advanceTimersByTimeAsync(0);
    ws.reply({ makers: [maker(KEY), maker(KEY2)] });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetcher).toHaveBeenCalledTimes(4);
    d.stop();
  });

  it('reports an unreachable node and reconnects with back-off', () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const d = new OffersNodeDiscovery({
      url: 'ws://127.0.0.1:9470',
      socket: (u) => fake(sockets, u),
      fetchPrices: () => Promise.resolve(null),
    });
    d.start();
    sockets[0]!.onclose?.({ code: 1006, reason: '' });
    expect(d.getSnapshot().error).toMatch(/Cannot reach the discovery node/);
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
      fetchPrices: () => Promise.resolve(null),
    });
    d.start();
    const ws = sockets[0]!;
    ws.onopen?.();
    ws.onmessage?.({
      data: JSON.stringify({ jsonrpc: '2.0', id: ws.sent[0]!.id, error: { code: -32602, message: 'bad filter' } }),
    });
    await flush();
    expect(d.getSnapshot().error).toMatch(/-32602: bad filter/);
    expect(ws.closed).toBe(true);
    d.stop();
  });
});
