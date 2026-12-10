// Mainnet suite `kas2sat-refund` (spec §11.3): the maker cannot pay, so the app refunds the KAS after the lock time
// and the grace period. Moves real funds (E2E_RUN_SWAP=1); about 20 minutes.
// The maker is kept from paying by funding only HALF of the amount (owner decision): it never pays an underfunded
// contract, so the refund is certain.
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

test('KAS → LN refund: a half-funded contract is refunded after the lock time', async () => {
  requireSwapEnv('refund');
  test.setTimeout(minutes(90));
  clearInputs();
  const taker = await Taker.start(swapProfile('kas2sat-refund'));
  const stop = recordEvents(taker, 'kas2sat-refund');
  try {
    await taker.createVault(SWAP.password);
    await expect(taker.page.getByRole('contentinfo', { name: 'Status' })).toContainText('Kaspa node connected', {
      timeout: 120_000,
    });
    // Short invoices are allowed for this test only.
    await taker.goto('Settings');
    await taker.field('Minimum invoice time left (minutes)').fill('5');
    await taker.page.getByRole('form', { name: 'Advanced' }).getByRole('button', { name: 'Save' }).click();

    await ready(taker);
    const q = await quote(taker, 'kas2sat', SWAP.refund!);
    await provideInvoice(taker, q, 10);
    await start(taker);

    await expect(currentStep(taker).getByText('Fund before')).toBeVisible({ timeout: minutes(2) });
    const amount = await fieldValue(taker, 'Amount (KAS)');
    const address = await fieldValue(taker, 'Contract address');
    const half = (Math.floor((Number(amount) / 2) * 1e8) / 1e8).toFixed(8).replace(/\.?0+$/, '');
    await actionRequired(
      'fund HALF of the contract',
      [
        `Send ${half} KAS (half of ${amount}) from your Kaspa wallet to:`,
        address,
        'Do it now. Do NOT send the rest: the maker must not pay.',
      ],
      `${address}?amount=${half}`,
    );
    await expect(currentStep(taker).getByText(/KAS received: send the rest|already in it/)).toBeVisible({
      timeout: minutes(9),
    });
    done();
    process.stdout.write('\nFUNDED (half): the refund is sent when the invoice expires + 3 minutes\n');
    await expect(badge(taker, 'Refunding your KAS')).toBeVisible({ timeout: minutes(20) });
    process.stdout.write('\nREFUNDING: refund sent, waiting for confirmations\n');
    await expect(badge(taker, 'Refunded')).toBeVisible({ timeout: minutes(20) });
    process.stdout.write(`\nREFUNDED to ${SWAP.refund}\n`);
    expect.soft(taker.errors, 'console errors').toEqual([]);
  } finally {
    stop();
    await taker.close();
  }
});
