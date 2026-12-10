// Shared steps of the funded mainnet suites (spec §11.3). Nothing here moves funds by itself: every payment is made
// by you, in your own wallets, when an ACTION REQUIRED box asks for it. Values for the app window (your invoice, the
// preimage) are handed to the running test as files in e2e-out/input/ (`<name>.txt`), and the test fills them in.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import QRCode from 'qrcode';
import { expect, test, type Locator } from '@playwright/test';
import type { Taker } from '../driver';

const env = process.env;
export const SWAP = {
  run: env.E2E_RUN_SWAP === '1',
  password: env.E2E_PASSWORD ?? 'e2e-swap-password',
  payout: env.E2E_PAYOUT_KAS_ADDRESS,
  refund: env.E2E_REFUND_KAS_ADDRESS,
  /** Onion (swap endpoint) of the maker to use; otherwise the first online one. */
  maker: env.E2E_MAKER,
  /** KAS amount (LN → KAS); otherwise the maker's minimum. */
  kas: env.E2E_KAS,
  /** Sat amount (KAS → LN, quoted in sats so a new quote keeps the invoice amount); otherwise about 2 × the minimum. */
  sats: env.E2E_SATS ? Number(env.E2E_SATS) : undefined,
  maxSats: env.E2E_MAX_SATS ? Number(env.E2E_MAX_SATS) : undefined,
  maxKas: env.E2E_MAX_KAS ? Number(env.E2E_MAX_KAS) : undefined,
};

export const OUT = path.resolve('e2e-out');

/**
 * A profile that is never deleted: a funded swap's keys live in its vault, so it must survive a failed test (open it
 * with the app: `electron . --user-data-dir=<path>`, password E2E_PASSWORD).
 */
export function swapProfile(suite: string): string {
  const folder = path.join(OUT, 'profiles', `${suite}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  mkdirSync(folder, { recursive: true });
  process.stdout.write(`Profile (kept): ${folder}\n`);
  return folder;
}

/** Skips unless funded runs are enabled and the needed addresses are set. */
export function requireSwapEnv(...vars: ('payout' | 'refund')[]): void {
  test.skip(!SWAP.run, 'Moves real funds: set E2E_RUN_SWAP=1 to run it');
  for (const v of vars) {
    test.skip(!SWAP[v], `Set E2E_${v.toUpperCase()}_KAS_ADDRESS`);
  }
}

/** Prints the box in the terminal and writes it (plus a QR PNG) to e2e-out/. */
export async function actionRequired(title: string, lines: string[], qr?: string): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const body = [`ACTION REQUIRED — ${title}`, '', ...lines, '', `(${new Date().toLocaleTimeString('en-GB')})`];
  const width = Math.min(110, Math.max(...body.map((l) => l.length)) + 4);
  const bar = '═'.repeat(width);
  const box = [
    `╔${bar}╗`,
    ...body.flatMap((l) =>
      (l.match(new RegExp(`.{1,${width - 4}}`, 'g')) ?? ['']).map((p) => `║  ${p.padEnd(width - 4)}  ║`),
    ),
    `╚${bar}╝`,
  ].join('\n');
  process.stdout.write(`\n\x07${box}\n\n`);
  writeFileSync(path.join(OUT, 'ACTION_REQUIRED.txt'), `${body.join('\n')}\n`);
  if (qr) {
    await QRCode.toFile(path.join(OUT, 'ACTION_REQUIRED.png'), qr, { width: 420, margin: 2 });
    process.stdout.write(`QR code: ${path.join(OUT, 'ACTION_REQUIRED.png')}\n\n`);
  }
}

export function done(): void {
  writeFileSync(path.join(OUT, 'ACTION_REQUIRED.txt'), 'Nothing to do right now.\n');
}

/** Appends what the swap screen shows to e2e-out/events.jsonl whenever it changes. Returns a stop function. */
export function recordEvents(taker: Taker, suite: string): () => void {
  mkdirSync(OUT, { recursive: true });
  let last = '';
  let stopped = false;
  const tick = async () => {
    if (stopped) return;
    try {
      const url = taker.page.url();
      const step = await currentStep(taker).innerText({ timeout: 2000 });
      const steps = await taker.page
        .getByRole('list', { name: 'Swap progress' })
        .locator('li')
        .evaluateAll((els) => els.map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim()));
      const line = JSON.stringify({ suite, swap: url.split('/swap/')[1], steps, step: step.replace(/\s+/g, ' ') });
      // Countdowns and confirmation counts change every tick: only a change of wording is an event.
      const key = line.replace(/\d+/g, '#');
      if (key !== last) {
        last = key;
        appendFileSync(
          path.join(OUT, 'events.jsonl'),
          `${JSON.stringify({ at: new Date().toISOString(), ...JSON.parse(line) })}\n`,
        );
      }
    } catch {
      // Page between screens, or closed.
    }
    if (!stopped) setTimeout(() => void tick(), 3000);
  };
  void tick();
  return () => {
    stopped = true;
  };
}

export const currentStep = (taker: Taker): Locator => taker.page.getByRole('region', { name: 'Current step' });

/** The full value behind a field of the swap screen (invoice, address, amount). */
export async function fieldValue(taker: Taker, label: string): Promise<string> {
  const dd = taker.page
    .locator('dt', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) })
    .locator('xpath=following-sibling::dd[1]');
  const v = await dd.first().getAttribute('data-value');
  if (!v) throw new Error(`No value for ${label}`);
  return v;
}

/** Waits until a node is connected and a maker can be chosen. */
export async function ready(taker: Taker): Promise<void> {
  await expect(taker.page.getByRole('contentinfo', { name: 'Status' })).toContainText('Kaspa node connected', {
    timeout: 120_000,
  });
  await taker.goto('New swap');
  await expect(taker.page.getByLabel('Maker')).toBeVisible({ timeout: 300_000 });
  if (SWAP.maker) {
    const option = taker.page.locator(`#maker option[data-endpoint="${SWAP.maker.replace(/:.*$/, '')}"]`);
    await expect(option, `maker ${SWAP.maker} online`).toHaveCount(1, { timeout: 300_000 });
    const pubkey = await option.getAttribute('value');
    if (!pubkey) throw new Error(`No key for maker ${SWAP.maker}`);
    await taker.page.getByLabel('Maker').selectOption(pubkey);
  }
}

export interface Quoted {
  kas: string;
  sats: number;
}

/** Fills the New swap form, asks for a quote and checks it against the E2E limits. */
export async function quote(taker: Taker, direction: 'sat2kas' | 'kas2sat', address: string): Promise<Quoted> {
  const page = taker.page;
  await page.getByRole('radio', { name: direction === 'sat2kas' ? 'LN → KAS' : 'KAS → LN' }).click();
  await page.getByRole('radio', { name: 'KAS', exact: true }).click();
  await page.locator('#amount').fill('');
  const hint = await page.locator('#amount-hint').innerText();
  const limits = /swaps ([\d.]+)–([\d.]+) KAS, around ([\d.]+)–/.exec(hint);
  if (!limits) throw new Error(`No offer limits shown: ${hint}`);
  const [minKas, maxKas, minPrice] = [Number(limits[1]), Number(limits[2]), Number(limits[3])];
  if (direction === 'sat2kas') {
    await page.locator('#amount').fill(SWAP.kas ?? String(Math.ceil(minKas)));
  } else {
    // Named in sats: a new quote (the quote lives a minute, the invoice takes longer) keeps the same sat amount.
    const sats = SWAP.sats ?? Math.round(Math.min(maxKas, Math.max(minKas * 2, minKas + 1)) * minPrice);
    await page.getByRole('radio', { name: 'sats', exact: true }).click();
    await page.locator('#amount').fill(String(sats));
  }
  await page.locator('#address').fill(address);
  await taker.button('Get quote').click();
  return readQuote(taker, direction);
}

async function readQuote(taker: Taker, direction: 'sat2kas' | 'kas2sat'): Promise<Quoted> {
  const page = taker.page;
  const card = page.getByRole('region', { name: 'Quote' });
  await expect(card).toBeVisible({ timeout: 180_000 });
  const row = (label: string) =>
    card
      .locator('div', { has: page.locator('dt', { hasText: label }) })
      .locator('dd')
      .first()
      .innerText();
  const sats = Number((await row(direction === 'sat2kas' ? 'You pay' : 'You receive')).replace(/[^\d]/g, ''));
  const kasText = (await row(direction === 'sat2kas' ? 'The maker locks' : 'You send')).replace(/ KAS$/, '');
  if (SWAP.maxSats !== undefined) expect(sats, 'E2E_MAX_SATS').toBeLessThanOrEqual(SWAP.maxSats);
  if (SWAP.maxKas !== undefined) expect(Number(kasText), 'E2E_MAX_KAS').toBeLessThanOrEqual(SWAP.maxKas);
  return { kas: kasText, sats };
}

const INPUT = path.join(OUT, 'input');

/** Clears values left from an earlier run. */
export function clearInputs(): void {
  rmSync(INPUT, { recursive: true, force: true });
  mkdirSync(INPUT, { recursive: true });
}

/**
 * Waits until `e2e-out/input/<name>.txt` exists, then returns (and removes) its content. Resolves null instead when
 * `skip()` says the value is no longer needed (you entered it in the app window yourself).
 */
export async function awaitInput(
  name: string,
  timeoutMs: number,
  skip: () => Promise<boolean> = () => Promise.resolve(false),
): Promise<string | null> {
  const file = path.join(INPUT, `${name}.txt`);
  process.stdout.write(`Waiting for ${file}\n`);
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (existsSync(file)) {
      const value = readFileSync(file, 'utf8').trim();
      if (value) {
        rmSync(file);
        return value;
      }
    }
    if (await skip()) {
      process.stdout.write(`${name}: entered in the app window\n`);
      return null;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`No ${name} received in time`);
}

/** KAS → LN: asks for your invoice, then pastes it (asking a new quote first if the old one expired). */
export async function provideInvoice(taker: Taker, q: Quoted, expiryMinutes: number): Promise<void> {
  await actionRequired('create a Lightning invoice', [
    `In your Lightning wallet create an invoice for exactly ${q.sats} sats that expires in ${expiryMinutes} minutes.`,
    'Send it to Claude in the chat; the test pastes it into the app.',
  ]);
  const typed = () => invoiceAccepted(taker).isVisible();
  const invoice = await awaitInput('invoice', minutes(20), typed);
  const refresh = taker.page.getByRole('button', { name: /Expired: get a new quote/ });
  if (await refresh.isVisible()) {
    await refresh.click();
    const fresh = await readQuote(taker, 'kas2sat');
    expect(fresh.sats, 'the new quote keeps the sat amount').toBe(q.sats);
  }
  if (invoice) await taker.field('Lightning invoice').fill(invoice);
  await expect(invoiceAccepted(taker), 'the app accepts the invoice').toBeVisible({ timeout: 10_000 });
  done();
}

/** LN → KAS: waits for the preimage of the paid invoice and claims the KAS with it. */
export async function providePreimage(taker: Taker, timeoutMs: number): Promise<void> {
  // Pasting it in the app window yourself also works: then the preimage field goes away.
  const typed = async () => (await taker.page.locator('#preimage').count()) === 0;
  const preimage = await awaitInput('preimage', timeoutMs, typed);
  if (!preimage) {
    done();
    return;
  }
  await taker.page.locator('#preimage').fill(preimage);
  await expect(taker.page.locator('#preimage-hint')).toHaveText(/This is the preimage of the swap invoice/);
  await taker.button('Claim my KAS').click();
  done();
}

/** Clicks Start swap and returns the new swap's id. */
export async function start(taker: Taker): Promise<string> {
  await taker.button('Start swap').click();
  await expect(taker.page).toHaveURL(/#\/swap\/[0-9a-f-]{36}$/, { timeout: 180_000 });
  return taker.page.url().split('/swap/')[1]!;
}

export const badge = (taker: Taker, text: string) =>
  taker.page.locator('[data-slot="badge"]', { hasText: new RegExp(`^${text}$`) }).first();

export const minutes = (n: number) => n * 60_000;

/** The app accepted the pasted invoice (amount and expiry). */
export const invoiceAccepted = (taker: Taker) => taker.page.locator('[data-invoice-check="ok"]');
