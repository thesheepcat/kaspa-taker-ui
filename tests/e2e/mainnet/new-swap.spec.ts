// Mainnet suite `quote` in the app (spec §11.3): the New swap page asks real makers for quotes through Tor and checks
// the user's invoice. Nothing is started, no funds move.
import { expect, test } from '@playwright/test';
import { makeInvoice } from '../../helpers/ln';
import { newProfile, removeProfiles, Taker } from '../driver';
import { quote, ready, invoiceAccepted } from './swap-kit';

test.afterAll(removeProfiles);

// A valid mainnet address nobody uses (from the test vectors); no swap is started, so nothing is sent to it.
const address = () => 'kaspa:qrkqwaqwgrphll40nveqfdme3fpc52fmem60x0c8pld4y9g4nz33yewu0q8wq';

test('quotes both directions and checks the invoice, without starting a swap', async () => {
  const taker = await Taker.start(newProfile());
  try {
    await taker.createVault('e2e-new-swap-password');
    await ready(taker);
    const page = taker.page;

    // Address and amount validation.
    await page.locator('#address').fill('kaspa:nope');
    await expect(page.locator('#address-hint')).toHaveText(/Not a Kaspa mainnet address/);
    await page.locator('#amount').fill('99999999');
    await expect(page.locator('#amount-hint')).toHaveText(/This maker swaps/);
    await expect(taker.button('Get quote')).toBeDisabled();
    await page.locator('#amount').fill('');

    // LN → KAS.
    const s = await quote(taker, 'sat2kas', address());
    expect(s.sats).toBeGreaterThan(0);
    await expect(page.getByRole('region', { name: 'Quote' })).toContainText('You receive about');
    await expect(taker.button('Start swap')).toBeEnabled();
    expect(await taker.axe()).toEqual([]);

    // KAS → LN: the invoice is checked before anything is sent.
    const k = await quote(taker, 'kas2sat', address());
    const invoiceField = taker.field('Lightning invoice');
    await expect(taker.button('Start swap')).toBeDisabled();
    const now = Math.floor(Date.now() / 1000);
    await invoiceField.fill(makeInvoice({ sats: k.sats + 5, timestamp: now, expiry: 3600 }).invoice);
    await expect(page.getByText(/needs/)).toBeVisible();
    await invoiceField.fill(makeInvoice({ sats: k.sats, timestamp: now, expiry: 600 }).invoice);
    await expect(page.getByText(/15 minutes/)).toBeVisible();
    await invoiceField.fill(makeInvoice({ sats: k.sats, timestamp: now, expiry: 3600 }).invoice);
    await expect(invoiceAccepted(taker)).toBeVisible();
    await expect(taker.button('Start swap')).toBeEnabled();
    expect(await taker.axe()).toEqual([]);
    expect(taker.errors).toEqual([]);
  } finally {
    await taker.close();
  }
});
