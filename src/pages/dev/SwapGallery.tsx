// Development only (not in the production build): every swap phase rendered with sample data, to review the screens
// without running a swap. Open #/dev/gallery in `npm run dev`.
import type { SwapRecord } from '@/core/swap/record';
import type { SwapEvent } from '@/core/swap/status';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Stepper } from '@/components/common/Stepper';
import { StatusBadge } from '@/components/swap/StatusBadge';
import { useNow } from '@/hooks/use-now';
import { swapView } from '@/lib/swap-view';
import { ActionPanel } from '@/pages/SwapDetail';

const ADDRESS = 'kaspa:qypq3lhp4fd3jqmfuv4wxf2dz3f0nqmfz8w5g4x9vzqxyh0ksdk66pg6l6tvgc4';
const P2SH = 'kaspa:pz2tx48xqpg9u8hgvemx4z3pvwj5jqdq3dmkmq6q8w2pu6lgl6xk2vxzz4ucc';
const INVOICE =
  'lnbc53740n1p5example0pp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpusp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygsrzjq0example';

function sample(now: number, over: Partial<SwapRecord>): SwapRecord {
  return {
    id: crypto.randomUUID(),
    schema: 1,
    createdAt: now - 120_000,
    updatedAt: now,
    direction: 'sat2kas',
    status: 'OPENED',
    maker: { pubkey: '51f834eacf4ceb5a4ad53cd9cd62a40dc9ad02ff228cc364ca380768fda610bc', swapEndpoint: 'x.onion' },
    identityPrivKey: '00',
    contractPrivKey: '00',
    contractAddress: ADDRESS,
    quote: {
      type: 'swap_quote',
      kas_amount: 100.001815,
      sat_amount: 5374,
      price: 53.19,
      fee: { kas_spend: 0.001815, btc_spend: 0, ln_fee: 54, kas_fund: 0.002047, btc_fund: 0 },
    },
    quoteText: '{}',
    kasLockSompi: '10000181500',
    satLock: 5374,
    price: 53.19,
    invoice: INVOICE,
    paymentHash: '00',
    timelockMs: now + 50 * 60_000,
    p2shAddress: P2SH,
    payoutAddress: ADDRESS,
    refundAddress: ADDRESS,
    fundedSeen: false,
    events: [],
    ...over,
  };
}

const TX = 'f1d2a8c0b9e7d6c5b4a3928170615243f1d2a8c0b9e7d6c5b4a3928170615243';

function cases(now: number): [string, SwapRecord, SwapEvent | undefined][] {
  const k = (over: Partial<SwapRecord>) =>
    sample(now, {
      direction: 'kas2sat',
      quote: { ...sample(now, {}).quote, kas_amount: 100 },
      kasLockSompi: '10000000000',
      satLock: 5018,
      ...over,
    });
  return [
    ['LN → KAS · opening', sample(now, { status: 'INIT', p2shAddress: undefined }), undefined],
    ['LN → KAS · maker funding', sample(now, {}), { status: 'waiting_funding', funded: 0n }],
    [
      'LN → KAS · confirmations',
      sample(now, { fundedSeen: true }),
      { status: 'waiting_confirmations', daaRemaining: 96 },
    ],
    ['LN → KAS · pay', sample(now, { fundedSeen: true, readyToPayAt: now }), { status: 'waiting_user_payment' }],
    [
      'LN → KAS · do not pay',
      sample(now, { fundedSeen: true }),
      { status: 'expired', error: 'Too little time is left to pay the invoice safely. Do not pay it.' },
    ],
    [
      'LN → KAS · claiming (retrying)',
      sample(now, { status: 'FUNDED', secret: 'ab', fundedSeen: true }),
      { status: 'funded', error: 'Redeem broadcast failed (2), retrying: RPC timeout' },
    ],
    [
      'LN → KAS · settling',
      sample(now, { status: 'COMPLETING', spendTxid: TX }),
      { status: 'completing', daaRemaining: 40 },
    ],
    ['LN → KAS · completed', sample(now, { status: 'COMPLETED', spendTxid: TX }), { status: 'completed' }],
    [
      'LN → KAS · expired (too late)',
      sample(now, {
        status: 'EXPIRED',
        readyToPayAt: now,
        error: 'Too late: the maker reclaimed the contract before the redeem',
      }),
      { status: 'expired' },
    ],
    ['KAS → LN · fund', k({}), { status: 'waiting_funding', funded: 0n }],
    ['KAS → LN · partly funded', k({}), { status: 'waiting_funding', funded: 4_000_000_000n }],
    [
      'KAS → LN · maker paying',
      k({ status: 'FUNDED', fundedSeen: true }),
      { status: 'monitoring', funded: 10_000_000_000n },
    ],
    [
      'KAS → LN · refunding',
      k({ status: 'REFUNDING', fundedSeen: true, spendTxid: TX, timelockMs: now - 600_000 }),
      { status: 'refunding', daaRemaining: 120 },
    ],
    ['KAS → LN · refunded', k({ status: 'REFUNDED', fundedSeen: true, spendTxid: TX }), { status: 'refunded' }],
    ['KAS → LN · completed', k({ status: 'COMPLETED', fundedSeen: true }), { status: 'completed' }],
    [
      'KAS → LN · failed',
      k({ status: 'FAILED', p2shAddress: undefined, error: 'Maker refused: Failed swap init' }),
      { status: 'failed' },
    ],
  ];
}

export function SwapGalleryPage() {
  const now = useNow();
  return (
    <main className="mx-auto max-w-4xl space-y-8 p-6">
      <h1 className="text-2xl font-semibold">Swap screens (development gallery)</h1>
      {cases(now).map(([title, r, ev]) => {
        const view = swapView(r, ev, now);
        return (
          <section key={title} aria-label={title} data-case={title} className="space-y-3">
            <h2 className="flex items-center gap-3 font-medium">
              {title} <StatusBadge view={view} />
            </h2>
            <Card>
              <CardContent className="pt-2">
                <Stepper steps={view.steps} label={`${title} progress`} />
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>{view.headline}</CardTitle>
              </CardHeader>
              <CardContent className="mt-4">
                <ActionPanel r={r} ev={ev} phase={view.phase} now={now} />
              </CardContent>
            </Card>
          </section>
        );
      })}
    </main>
  );
}
