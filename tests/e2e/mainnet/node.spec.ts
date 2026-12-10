// Mainnet suite `node` (spec §11.3): the Kaspa node connection, through the public Resolver and, when
// E2E_NODE_URL is set (e.g. ws://192.168.1.250:17110), through the user's own node. No funds.
import { expect, test } from '@playwright/test';
import { newProfile, removeProfiles, Taker } from '../driver';

const PASSWORD = process.env.E2E_PASSWORD ?? 'e2e-node-password';
const NODE_URL = process.env.E2E_NODE_URL;

test.describe.configure({ mode: 'serial' });
test.afterAll(removeProfiles);

const profile = newProfile();
const statusBar = (taker: Taker) => taker.page.getByRole('contentinfo', { name: 'Status' });

test('connects to a mainnet node through the public Resolver', async () => {
  const taker = await Taker.start(profile);
  try {
    await taker.createVault(PASSWORD);
    await expect(statusBar(taker)).toContainText('Kaspa node connected · DAA', { timeout: 90_000 });
    expect(taker.errors).toEqual([]);
  } finally {
    await taker.close();
  }
});

test('tests, saves and uses a custom node', async () => {
  test.skip(!NODE_URL, 'Set E2E_NODE_URL to a mainnet wRPC (Borsh) node with --utxoindex');
  const taker = await Taker.start(profile);
  try {
    await taker.unlock(PASSWORD);
    await expect(taker.heading('Markets')).toBeVisible({ timeout: 60_000 });
    await taker.goto('Settings');
    const card = taker.page.getByRole('form', { name: 'Kaspa node' });
    await card.getByRole('radio', { name: 'My node' }).click();
    await card.getByLabel('wRPC URL').fill('ws://127.0.0.1:9');
    await card.getByRole('button', { name: 'Test' }).click();
    await expect(taker.page.getByText('The node cannot be used')).toBeVisible({ timeout: 60_000 });

    await card.getByLabel('wRPC URL').fill(NODE_URL!);
    await card.getByRole('button', { name: 'Test' }).click();
    await expect(taker.page.getByText('The node works')).toBeVisible({ timeout: 60_000 });
    await card.getByRole('button', { name: 'Save' }).click();
    await expect(card.getByRole('status')).toContainText(`Connected to ${NODE_URL}`, { timeout: 60_000 });
    await expect(statusBar(taker)).toContainText('Kaspa node connected', { timeout: 60_000 });
    // Stacked toasts are drawn faded behind the newest one: scan once they are gone.
    await expect(taker.page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 30_000 });
    expect(await taker.axe()).toEqual([]);
    // The deliberately wrong URL logs its own failed WebSocket.
    expect(taker.errors.filter((e) => !e.includes('ws://127.0.0.1:9/'))).toEqual([]);
  } finally {
    await taker.close();
  }
});
