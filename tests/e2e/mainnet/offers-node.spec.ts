// Maker discovery through a local p2p-market-discovery node (JSON-RPC over WebSocket, no cookie, origin app://taker).
// Opt-in: E2E_OFFERS_NODE=1 (URL in E2E_OFFERS_NODE_URL, default ws://127.0.0.1:9470). Checks `status` from the
// app's own origin, switches discovery to the node, then reports the makers every 30 s for E2E_MONITOR_MIN minutes.
import { expect, test } from '@playwright/test';
import { Taker } from '../driver';
import { swapProfile } from './swap-kit';

const URL = process.env.E2E_OFFERS_NODE_URL ?? 'ws://127.0.0.1:9470';
const MONITOR_MIN = Number(process.env.E2E_MONITOR_MIN ?? '30');
const log = (line: string) => process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);

test('p2p-market-discovery node: status from app://taker, then makers and their prices on the Markets page', async () => {
  test.skip(!process.env.E2E_OFFERS_NODE, 'Set E2E_OFFERS_NODE=1 with a p2p-market-discovery node running');
  test.setTimeout((MONITOR_MIN + 5) * 60_000);
  const taker = await Taker.start(swapProfile('offers-node'));
  try {
    await taker.createVault('e2e-offers-password');
    const origin = await taker.page.evaluate(() => window.location.origin);
    log(`ORIGIN ${origin}`);

    const status = await taker.page.evaluate(
      (url) =>
        new Promise<string>((resolve) => {
          const ws = new WebSocket(url);
          const timer = setTimeout(() => resolve('TIMEOUT'), 10_000);
          ws.onopen = () => ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'status', params: {} }));
          ws.onmessage = (e) => {
            clearTimeout(timer);
            resolve(String(e.data));
            ws.close();
          };
          ws.onclose = (e) => {
            clearTimeout(timer);
            resolve(`CLOSED code=${e.code} (403 or unreachable)`);
          };
        }),
      URL,
    );
    log(`STATUS ${status.slice(0, 600)}`);
    expect(status).toContain('"result"');

    await taker.goto('Settings');
    const card = taker.page.getByRole('form', { name: 'Maker discovery' });
    await card.getByRole('radio', { name: 'p2p-market-discovery node' }).click();
    await card.getByLabel('JSON-RPC URL').fill(URL);
    await card.getByRole('button', { name: 'Save' }).click();
    log('DISCOVERY switched to the p2p-market-discovery node');

    const end = Date.now() + MONITOR_MIN * 60_000;
    let last = '';
    while (Date.now() < end) {
      const text = await card
        .getByRole('status')
        .textContent({ timeout: 5_000 })
        .then((t) => t?.trim() ?? '')
        .catch(async () => {
          await taker.page.screenshot({ path: 'e2e-out/offers-node.png' });
          return `CARD MISSING url=${taker.page.url()} errors=${JSON.stringify(taker.errors)} page=${(await taker.page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 300)}`;
        });
      if (text !== last) log(`DISCOVERY ${text}`);
      last = text;
      await taker.page.waitForTimeout(30_000);
    }
    await taker.goto('Markets');
    await taker.page.screenshot({ path: 'e2e-out/markets.png', fullPage: true });
    log(`MARKETS ${(await taker.page.getByRole('main').innerText()).replace(/\s+/g, ' ').slice(0, 1500)}`);
    expect.soft(taker.errors, 'console errors').toEqual([]);
  } finally {
    await taker.close();
  }
});
