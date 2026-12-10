// Continues a swap of a kept profile (e2e-out/profiles/…) after a test stopped: opens the app with that profile,
// shows what you still have to do, and waits until the swap ends. Set E2E_PROFILE (and E2E_SWAP for a swap other
// than the newest live one). Moves real funds only if it asks you to.
import { expect, test } from '@playwright/test';
import { Taker } from '../driver';
import {
  actionRequired,
  currentStep,
  done,
  fieldValue,
  minutes,
  providePreimage,
  recordEvents,
  SWAP,
} from './swap-kit';

test('continue a kept swap until it ends', async () => {
  const profile = process.env.E2E_PROFILE;
  test.skip(!profile, 'Set E2E_PROFILE to a kept profile folder');
  test.setTimeout(minutes(180));
  const taker = await Taker.start(profile!);
  const stop = recordEvents(taker, 'continue');
  try {
    await taker.unlock(SWAP.password);
    await expect(taker.heading('Markets')).toBeVisible({ timeout: 60_000 });
    await taker.goto('Swaps');
    const row = process.env.E2E_SWAP
      ? taker.page.locator(`tr[data-swap-id="${process.env.E2E_SWAP}"]`)
      : taker.page.locator('tr[data-swap-id]').first();
    await row.getByRole('link', { name: /Open the swap/ }).click();
    process.stdout.write(`\nREOPENED: ${taker.page.url()}\n`);

    const step = currentStep(taker);
    const ended = taker.page.locator('[data-slot="badge"]', { hasText: /^(Completed|Refunded|Expired|Failed)$/ });
    if (await step.getByText('Fund before').isVisible()) {
      const amount = await fieldValue(taker, 'Amount (KAS)');
      const address = await fieldValue(taker, 'Contract address');
      const deadline = await step.getByRole('timer').innerText();
      await actionRequired(
        'fund the contract',
        [`Send exactly ${amount} KAS from your Kaspa wallet to:`, address, deadline],
        `${address}?amount=${amount}`,
      );
    } else if (await step.getByText('Pay before').isVisible()) {
      await actionRequired('pay the invoice', [
        'Pay the invoice shown in the app, then send the preimage to Claude (or paste it in the app).',
      ]);
      await providePreimage(taker, minutes(65));
    }
    await expect(
      taker.page.locator('[data-slot="badge"]', { hasText: 'Waiting for the maker to pay' }).or(ended),
    ).toBeVisible({
      timeout: minutes(60),
    });
    done();
    process.stdout.write(`\nSTATUS: ${await taker.page.locator('[data-slot="badge"]').first().innerText()}\n`);
    await expect(ended).toBeVisible({ timeout: minutes(120) });
    process.stdout.write(`\nENDED: ${await ended.first().innerText()}\n`);
  } finally {
    stop();
    await taker.close();
  }
});
