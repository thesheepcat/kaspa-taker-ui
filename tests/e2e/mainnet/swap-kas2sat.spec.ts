// Mainnet suite `kas2sat` (spec §11.3): a full KAS → LN swap. Moves real funds (E2E_RUN_SWAP=1).
// You: create an invoice and hand it over (e2e-out/input/invoice.txt), then fund the contract from your Kaspa wallet.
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
  quote,
  ready,
  recordEvents,
  requireSwapEnv,
  start,
  SWAP,
} from './swap-kit';

test('KAS → LN: hand over an invoice, fund the contract, get paid', async () => {
  requireSwapEnv('refund');
  test.setTimeout(minutes(120));
  clearInputs();
  const taker = await Taker.start(swapProfile('kas2sat'));
  const stop = recordEvents(taker, 'kas2sat');
  try {
    await taker.createVault(SWAP.password);
    await ready(taker);
    const q = await quote(taker, 'kas2sat', SWAP.refund!);
    await provideInvoice(taker, q, 60);
    await start(taker);

    await expect(currentStep(taker).getByText('Fund before')).toBeVisible({ timeout: minutes(2) });
    expect.soft(await taker.axe(), 'accessibility').toEqual([]);
    const amount = await fieldValue(taker, 'Amount (KAS)');
    const address = await fieldValue(taker, 'Contract address');
    const deadline = await currentStep(taker).getByRole('timer').innerText();
    await actionRequired(
      'fund the contract',
      [
        `Send exactly ${amount} KAS from your Kaspa wallet to:`,
        address,
        deadline,
        'One transaction if you can. Then the maker pays your invoice.',
      ],
      `${address}?amount=${amount}`,
    );
    await expect(badge(taker, 'Waiting for the maker to pay')).toBeVisible({ timeout: minutes(60) });
    done();
    process.stdout.write('\nFUNDED: waiting for the maker to pay the invoice and claim the KAS\n');
    await expect(badge(taker, 'Completed')).toBeVisible({ timeout: minutes(60) });
    process.stdout.write('\nCOMPLETED: check that your Lightning wallet received the payment\n');
    expect.soft(taker.errors, 'console errors').toEqual([]);
  } finally {
    stop();
    await taker.close();
  }
});
