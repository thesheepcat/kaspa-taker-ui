// Live suite `quote` (spec §11.3): every online maker on mainnet is found over P2P and quoted in both directions,
// by KAS and by sats, through Tor; each quote passes the same checks as in the app. No swap is started, no funds move.
// Needs Tor (E2E_TOR_HOST/PORT, default 127.0.0.1:9050). Kaspa node: E2E_NODE_URL (Borsh wRPC) or the Resolver.
import { afterAll, expect, it } from 'vitest';
import { Discovery } from '@/core/p2p/discovery';
import { MakerClient } from '@/core/protocol/maker-client';
import { RpcChainClient } from '@/core/chain/rpc-chain-client';
import { DEFAULT_SEEDS } from '@/core/settings';
import { SwapEngine } from '@/core/swap/engine';
import type { QuoteRequest } from '@/core/swap/quote';
import { p2pTransport, makerTransport } from './tor-node';

const transport = p2pTransport();
const discovery = new Discovery({ transport, seeds: DEFAULT_SEEDS });
const chain = new RpcChainClient(
  process.env.E2E_NODE_URL
    ? { kind: 'custom', url: process.env.E2E_NODE_URL, encoding: 'borsh' }
    : { kind: 'resolver' },
);

afterAll(async () => {
  discovery.stop();
  transport.closeAll();
  await chain.disconnect();
});

interface Offer {
  price: number;
  min_amount: number;
  max_amount: number;
}

/**
 * Requests inside the maker's advertised range: satkas offers are `{price (sat/KAS), min_amount, max_amount}` with
 * the amounts in KAS (maker.py `price, min_kas, max_kas`). The middle of the lowest tier, by KAS and by sats.
 */
function requestsFor(offersRaw: Record<string, unknown> | null): QuoteRequest[] {
  const out: QuoteRequest[] = [];
  for (const side of ['sat2kas', 'kas2sat'] as const) {
    const tiers = (offersRaw?.[side] ?? []) as Offer[];
    const tier = [...tiers].sort((a, b) => a.min_amount - b.min_amount)[0];
    if (!tier) continue;
    const kas = Math.round((tier.min_amount + tier.max_amount) / 2);
    out.push({ swapType: side, named: { kas } }, { swapType: side, named: { sat: Math.round(kas * tier.price) } });
  }
  return out;
}

async function waitFor(cond: () => boolean, ms: number) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 1000));
}

it('quotes every online maker in both directions', { timeout: 600_000 }, async () => {
  await chain.connect();
  discovery.start();
  const online = () => discovery.getSnapshot().makers.filter((m) => m.online && m.swapEndpoint);
  await waitFor(() => online().length > 0, 180_000);
  // Give the other makers a moment to answer before the list is taken.
  await waitFor(() => discovery.getSnapshot().connecting === 0, 60_000);
  const makers = online();
  expect(makers.length, 'no maker online').toBeGreaterThan(0);

  const engine = new SwapEngine({
    chain,
    store: { load: () => [], save: () => Promise.resolve() },
    makerClient: (m) => new MakerClient(makerTransport, m.swapEndpoint, m.pubkey),
    settings: () => ({
      minDaaConfirmations: 150,
      kas2satMinInvoiceRemainingS: 900,
      lnFeeCap: { minSats: 20, ratio: 0.02 },
    }),
  });

  const failures: string[] = [];
  const results: string[] = [];
  for (const m of makers) {
    const requests = requestsFor(m.offersRaw);
    if (requests.length === 0) failures.push(`${m.pubkey.slice(0, 8)}: no sat2kas/kas2sat offers`);
    for (const request of requests) {
      const label = `${m.pubkey.slice(0, 8)} ${request.swapType} ${JSON.stringify(request.named)}`;
      try {
        const { quote } = await engine.quote({ pubkey: m.pubkey, swapEndpoint: m.swapEndpoint! }, request);
        results.push(`${label}: ${quote.kas_amount} KAS ⇄ ${quote.sat_amount} sats @ ${quote.price}`);
      } catch (e) {
        failures.push(`${label}: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`);
      }
    }
  }
  process.stdout.write(`\n${results.join('\n')}\n`);
  expect(failures).toEqual([]);
});
