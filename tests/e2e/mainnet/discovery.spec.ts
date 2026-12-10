// Mainnet suite `discovery` (spec §11.3): real seeds and makers over Tor. No funds, no manual steps.
import { expect, test } from '@playwright/test';
import { newProfile, removeProfiles, Taker } from '../driver';

const PASSWORD = process.env.E2E_PASSWORD ?? 'e2e-discovery-password';
const PUBKEY = /^[0-9a-f]{64}$/;

test.describe.configure({ mode: 'serial' });
test.afterAll(removeProfiles);

const profile = newProfile();

test('real makers are found through the P2P seeds and listed with onion address and key', async () => {
  const taker = await Taker.start(profile);
  try {
    await taker.createVault(PASSWORD);
    const table = taker.page.getByRole('table', { name: 'Makers' });
    const online = table.getByRole('row').filter({ hasText: 'Online' });
    await expect(online.first()).toBeVisible({ timeout: 180_000 });
    // Relayed pings bring in the other makers too; give them a moment.
    await expect.poll(() => online.count(), { timeout: 150_000 }).toBeGreaterThanOrEqual(2);

    for (const row of await online.all()) {
      expect(await row.getAttribute('data-pubkey')).toMatch(PUBKEY);
      await expect(row).toContainText('.onion');
      await expect(row.getByRole('link', { name: 'Swap' })).toBeVisible();
    }
    await expect(taker.page.getByRole('contentinfo', { name: 'Status' })).toContainText(/[1-9]\d* makers? online/);
    expect(taker.errors).toEqual([]);
  } finally {
    await taker.close();
  }
});

test('known makers are remembered across restarts', async () => {
  const taker = await Taker.start(profile);
  try {
    await taker.unlock(PASSWORD);
    const rows = taker.page.getByRole('table', { name: 'Makers' }).getByRole('row');
    // Header + at least one maker, straight from peers.json before any connection is up.
    await expect.poll(() => rows.count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    await expect(rows.filter({ hasText: 'Online' }).first()).toBeVisible({ timeout: 180_000 });
  } finally {
    await taker.close();
  }
});
