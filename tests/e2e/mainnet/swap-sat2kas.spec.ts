// Mainnet suite `sat2kas` (spec §11.3): a full LN → KAS swap. Moves real funds (E2E_RUN_SWAP=1).
// You: pay the invoice in your Lightning wallet and hand over the preimage (e2e-out/input/preimage.txt).
import { expect, test } from '@playwright/test';
import { Taker } from '../driver';
import {
  swapProfile,
  actionRequired,
  badge,
  clearInputs,
  currentStep,
  fieldValue,
  minutes,
  providePreimage,
  quote,
  ready,
  recordEvents,
  requireSwapEnv,
  start,
  SWAP,
} from './swap-kit';

test('LN → KAS: pay the invoice, hand over the preimage, receive the KAS', async () => {
  requireSwapEnv('payout');
  test.setTimeout(minutes(100));
  clearInputs();
  const taker = await Taker.start(swapProfile('sat2kas'));
  const stop = recordEvents(taker, 'sat2kas');
  try {
    await taker.createVault(SWAP.password);
    await ready(taker);
    const q = await quote(taker, 'sat2kas', SWAP.payout!);
    await start(taker);

    // The maker locks the KAS; the app waits for the confirmations before showing the invoice.
    await expect(currentStep(taker).getByText('Pay before')).toBeVisible({ timeout: minutes(30) });
    expect.soft(await taker.axe(), 'accessibility').toEqual([]);
    const invoice = await fieldValue(taker, 'Lightning invoice');
    const deadline = await currentStep(taker).getByRole('timer').innerText();
    await actionRequired(
      'pay the Lightning invoice',
      [
        `Pay ${q.sats} sats with your Lightning wallet (QR code: e2e-out/ACTION_REQUIRED.png):`,
        invoice,
        deadline,
        'Then send the payment preimage your wallet shows to Claude in the chat.',
      ],
      `lightning:${invoice}`,
    );
    await providePreimage(taker, minutes(65));
    await expect(badge(taker, 'Completed')).toBeVisible({ timeout: minutes(30) });
    await expect(currentStep(taker).getByRole('link', { name: /Claim transaction/ })).toBeVisible();
    process.stdout.write(`\nCOMPLETED: the KAS went to ${SWAP.payout}\n`);
    expect.soft(taker.errors, 'console errors').toEqual([]);
  } finally {
    stop();
    await taker.close();
  }
});
