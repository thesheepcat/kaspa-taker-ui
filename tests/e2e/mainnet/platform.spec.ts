// Mainnet suite `platform` (spec §11.3): no funds, no manual steps. Needs Tor on 127.0.0.1:9050.
import { expect, test } from '@playwright/test';
import { newProfile, removeProfiles, Taker } from '../driver';

const PASSWORD = process.env.E2E_PASSWORD ?? 'e2e-platform-password';
const NEW_PASSWORD = `${PASSWORD}-changed`;

test.describe.configure({ mode: 'serial' });
test.afterAll(removeProfiles);

const profile = newProfile();

test('first run creates the vault; every page passes the accessibility check', async () => {
  const taker = await Taker.start(profile);
  try {
    await taker.createVault(PASSWORD);
    for (const page of ['Markets', 'New swap', 'Swaps', 'Settings'] as const) {
      await taker.goto(page);
      expect(await taker.axe(), page).toEqual([]);
    }
    expect(taker.errors).toEqual([]);
  } finally {
    await taker.close();
  }
});

test('a restart asks for the password and refuses a wrong one', async () => {
  const taker = await Taker.start(profile);
  try {
    await expect(taker.heading('Unlock your vault')).toBeVisible();
    expect(await taker.axe()).toEqual([]);
    await taker.unlock('not the password');
    await expect(taker.page.getByRole('alert')).toHaveText('Wrong password.', { timeout: 60_000 });
    await taker.field('Password').fill(PASSWORD);
    await taker.button('Unlock').click();
    await expect(taker.heading('Markets')).toBeVisible({ timeout: 60_000 });
  } finally {
    await taker.close();
  }
});

test('Tor check, settings persistence and password change', async () => {
  const taker = await Taker.start(profile);
  try {
    await taker.unlock(PASSWORD);
    await expect(taker.heading('Markets')).toBeVisible({ timeout: 60_000 });
    await taker.goto('Settings');

    // Tor: a wrong port is reported, the right one works.
    const tor = taker.page.getByRole('form', { name: 'Tor' });
    await taker.field('Port').fill('9');
    await taker.button('Save and test').click();
    await expect(tor.getByRole('status')).toContainText('Not reachable', { timeout: 20_000 });
    await taker.field('Port').fill('9050');
    await taker.button('Save and test').click();
    await expect(tor.getByRole('status')).toContainText('Reachable', { timeout: 20_000 });

    await taker.page.getByRole('radio', { name: 'Dark theme' }).click();
    await expect(taker.page.locator('html')).toHaveClass(/dark/);

    await taker.button('Change password').click();
    const dialog = taker.page.getByRole('dialog');
    await dialog.getByLabel('Current password', { exact: true }).fill('wrong password');
    await dialog.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD);
    await dialog.getByLabel('Repeat new password', { exact: true }).fill(NEW_PASSWORD);
    await dialog.getByRole('button', { name: 'Change password' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('The current password is wrong.', { timeout: 60_000 });
    await dialog.getByLabel('Current password', { exact: true }).fill(PASSWORD);
    await dialog.getByRole('button', { name: 'Change password' }).click();
    await expect(dialog).toBeHidden({ timeout: 60_000 });
    expect(taker.errors).toEqual([]);
  } finally {
    await taker.close();
  }
});

test('after a restart the new password and the settings are in effect', async () => {
  const taker = await Taker.start(profile);
  try {
    await expect(taker.page.locator('html')).toHaveClass(/dark/);
    await taker.unlock(NEW_PASSWORD);
    await expect(taker.heading('Markets')).toBeVisible({ timeout: 60_000 });
    await taker.goto('Settings');
    await expect(taker.field('Port')).toHaveValue('9050');
    await expect(taker.page.getByRole('radio', { name: 'Dark theme' })).toHaveAttribute('aria-checked', 'true');
  } finally {
    await taker.close();
  }
});
