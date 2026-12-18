// Visible walkthrough of maker discovery through a p2p-market-discovery node. Opt-in: E2E_GUI_DEMO=1.
// Opens the app in a new profile preset to the node, creates a vault, shows Settings, then Markets in both
// directions, switching every 20 s and logging what the page shows, for E2E_DEMO_MIN minutes (default 15).
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from '@playwright/test';
import { Taker } from '../driver';

const URL = process.env.E2E_OFFERS_NODE_URL ?? 'ws://127.0.0.1:9470';
const MINUTES = Number(process.env.E2E_DEMO_MIN ?? '15');
const log = (line: string) => process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);

test('demo: makers and offers from the p2p-market-discovery node', async () => {
  test.skip(!process.env.E2E_GUI_DEMO, 'Set E2E_GUI_DEMO=1');
  test.setTimeout((MINUTES + 3) * 60_000);
  const profile = path.resolve('e2e-out/profiles', `gui-demo-${Date.now()}`);
  mkdirSync(profile, { recursive: true });
  const node = process.env.E2E_NODE_URL
    ? { kind: 'custom', url: process.env.E2E_NODE_URL, encoding: 'borsh' }
    : { kind: 'resolver' };
  writeFileSync(
    path.join(profile, 'settings.json'),
    JSON.stringify({ version: 1, discovery: 'offers-node', offersNodeUrl: URL, node }),
  );
  const taker = await Taker.start(profile);
  const page = taker.page;
  try {
    await taker.createVault('demo-password');
    await taker.goto('Settings');
    const card = page.getByRole('form', { name: 'Maker discovery' });
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(5_000);
    log(`SETTINGS ${(await card.getByRole('status').textContent())?.trim()}`);
    await taker.goto('Markets');
    const end = Date.now() + MINUTES * 60_000;
    let side: 'LN → KAS' | 'KAS → LN' = 'LN → KAS';
    while (Date.now() < end) {
      const toggle = page.getByRole('radio', { name: side });
      if (await toggle.isVisible()) await toggle.click();
      await page.waitForTimeout(2_000);
      const table = page.getByRole('table', { name: 'Makers' });
      const rows = (await table.isVisible())
        ? (await table.getByRole('row').allInnerTexts()).slice(1).map((r) => r.replace(/\s+/g, ' ').trim())
        : [(await page.getByRole('main').innerText()).replace(/\s+/g, ' ').slice(0, 200)];
      log(`MARKETS ${side}: ${rows.length} row(s)\n  ${rows.join('\n  ')}`);
      await page.waitForTimeout(18_000);
      side = side === 'LN → KAS' ? 'KAS → LN' : 'LN → KAS';
    }
  } finally {
    await taker.close();
  }
});
