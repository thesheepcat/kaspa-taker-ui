// Launch smoke (CI): the built or packaged app starts, creates a vault and renders every page.
// Works without Tor or network: makers are simply not found.
import { expect, test } from '@playwright/test';
import { newProfile, removeProfiles, Taker } from './driver';

test.afterAll(removeProfiles);

test('the app starts, creates a vault and renders every page', async () => {
  const taker = await Taker.start(newProfile());
  try {
    await taker.createVault('smoke-test-password');
    for (const page of ['Settings', 'Swaps', 'New swap', 'Markets'] as const) await taker.goto(page);
    await expect(taker.page.getByRole('contentinfo', { name: 'Status' })).toContainText('Vault unlocked');
    expect(taker.errors).toEqual([]);
  } finally {
    await taker.close();
  }
});
