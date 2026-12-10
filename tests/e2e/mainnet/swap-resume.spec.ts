// Mainnet suite `resume` (spec §11.3): the app is killed in the middle of swaps and finishes them after a restart.
// Moves real funds (E2E_RUN_SWAP=1).
import { expect, test } from '@playwright/test';
import { Taker } from '../driver';
import {
  swapProfile,
  actionRequired,
  badge,
  clearInputs,
  currentStep,
  done,
  fieldValue,
  minutes,
  provideInvoice,
  providePreimage,
  quote,
  ready,
  recordEvents,
  requireSwapEnv,
  start,
  SWAP,
} from './swap-kit';

async function reopen(profile: string, id: string): Promise<Taker> {
  const taker = await Taker.start(profile);
  await taker.unlock(SWAP.password);
  await expect(taker.heading('Markets')).toBeVisible({ timeout: 60_000 });
  await taker.goto('Swaps');
  await taker.page
    .locator(`tr[data-swap-id="${id}"]`)
    .getByRole('link', { name: /Open the swap/ })
    .click();
  return taker;
}

test('LN → KAS: killed while the invoice is shown, paid meanwhile, completed after the restart', async () => {
  requireSwapEnv('payout');
  test.setTimeout(minutes(100));
  clearInputs();
  const profile = swapProfile('resume');
  let taker = await Taker.start(profile);
  let stop = recordEvents(taker, 'resume-sat2kas');
  try {
    await taker.createVault(SWAP.password);
    await ready(taker);
    const q = await quote(taker, 'sat2kas', SWAP.payout!);
    const id = await start(taker);
    await expect(currentStep(taker).getByText('Pay before')).toBeVisible({ timeout: minutes(30) });
    const invoice = await fieldValue(taker, 'Lightning invoice');
    stop();
    await taker.kill();
    process.stdout.write('\nKILLED: the app was killed while showing the invoice\n');

    await actionRequired(
      'pay while the app is closed',
      [
        `Pay ${q.sats} sats now (QR code: e2e-out/ACTION_REQUIRED.png):`,
        invoice,
        'Then send the preimage to Claude in the chat. The app restarts meanwhile.',
      ],
      `lightning:${invoice}`,
    );
    taker = await reopen(profile, id);
    stop = recordEvents(taker, 'resume-sat2kas');
    process.stdout.write('\nRESTARTED: the swap is open again\n');
    await expect(currentStep(taker).getByText('Paste the payment preimage')).toBeVisible();
    await providePreimage(taker, minutes(65));
    await expect(badge(taker, 'Completed')).toBeVisible({ timeout: minutes(30) });
    process.stdout.write(`\nCOMPLETED: the KAS went to ${SWAP.payout}\n`);
    expect.soft(taker.errors, 'console errors').toEqual([]);
  } finally {
    stop();
    await taker.close().catch(() => undefined);
  }
});

test('KAS → LN: killed after funding, completion detected after the restart', async () => {
  requireSwapEnv('refund');
  test.setTimeout(minutes(120));
  clearInputs();
  const profile = swapProfile('resume');
  let taker = await Taker.start(profile);
  let stop = recordEvents(taker, 'resume-kas2sat');
  try {
    await taker.createVault(SWAP.password);
    await ready(taker);
    const q = await quote(taker, 'kas2sat', SWAP.refund!);
    await provideInvoice(taker, q, 60);
    const id = await start(taker);
    await expect(currentStep(taker).getByText('Fund before')).toBeVisible({ timeout: minutes(2) });
    const amount = await fieldValue(taker, 'Amount (KAS)');
    const address = await fieldValue(taker, 'Contract address');
    await actionRequired(
      'fund the contract',
      [`Send exactly ${amount} KAS to:`, address, 'The app is killed as soon as it sees the funds.'],
      `${address}?amount=${amount}`,
    );
    await expect(badge(taker, 'Waiting for the maker to pay')).toBeVisible({ timeout: minutes(60) });
    done();
    stop();
    await taker.kill();
    process.stdout.write('\nKILLED after funding; restarting in 30 seconds\n');
    await new Promise((r) => setTimeout(r, 30_000));

    taker = await reopen(profile, id);
    stop = recordEvents(taker, 'resume-kas2sat');
    process.stdout.write('\nRESTARTED: the swap is open again\n');
    await expect(badge(taker, 'Completed')).toBeVisible({ timeout: minutes(60) });
    process.stdout.write('\nCOMPLETED: check that your Lightning wallet received the payment\n');
    expect.soft(taker.errors, 'console errors').toEqual([]);
  } finally {
    stop();
    await taker.close().catch(() => undefined);
  }
});
