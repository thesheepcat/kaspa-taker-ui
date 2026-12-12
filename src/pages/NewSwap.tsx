import { useId, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ArrowLeftRight, CircleCheck, Info, Loader2, RefreshCw, Server, Timer, TriangleAlert, Zap } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { CopyButton } from '@/components/common/CopyButton';
import { TorAlert } from '@/components/common/TorAlert';
import { offerRange, impliedKasRange, kasInOffer, type OfferRange } from '@/core/p2p/offers';
import type { SwapType } from '@/core/protocol/schemas';
import { isMainnetAddress } from '@/core/swap/contract';
import type { QuoteDraft } from '@/core/swap/engine';
import type { DecodedInvoice } from '@/core/swap/invoice';
import type { QuoteRequest } from '@/core/swap/quote';
import { parseKas, sompiToKas } from '@/core/units';
import { useNow } from '@/hooks/use-now';
import { duration, formatKas, formatSats, shorten } from '@/lib/format';
import { useAtom } from '@/services/atom';
import { useNodeState } from '@/services/chain-service';
import { useDiscovery } from '@/services/discovery-service';
import { engineState } from '@/services/swap-service';
import { torState } from '@/services/tor-service';
import { cn } from '@/lib/utils';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Unit = 'kas' | 'sat';

/** The amount the user typed, as a quote request, or the reason it cannot be one. */
function parseAmount(text: string, unit: Unit): { named: QuoteRequest['named'] } | { error: string } | null {
  if (!text.trim()) return null;
  if (unit === 'kas') {
    const sompi = parseKas(text);
    if (sompi === undefined || sompi <= 0n) return { error: 'Enter a KAS amount, up to 8 decimals' };
    return { named: { kas: sompiToKas(sompi) } };
  }
  if (!/^\s*\d{1,12}\s*$/.test(text) || Number(text) <= 0) return { error: 'Enter a whole number of sats' };
  return { named: { sat: Number(text) } };
}

function rangeProblem(range: OfferRange | null, named: QuoteRequest['named']): string | null {
  if (!range) return 'This maker has no offer in this direction';
  const limits = `This maker swaps ${formatKas(range.minKas)}–${formatKas(range.maxKas)} KAS in this direction`;
  if (named.kas !== undefined) return kasInOffer(range, named.kas) ? null : limits;
  const [lo, hi] = impliedKasRange(range, named.sat);
  return hi < range.minKas || lo > range.maxKas ? limits : null;
}

function Row({ label, value, hint, strong }: { label: string; value: string; hint?: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1">
      <dt className="text-sm text-muted-foreground">
        {label}
        {hint && <span className="block text-xs">{hint}</span>}
      </dt>
      <dd className={cn('text-right font-mono text-sm tabular-nums', strong && 'text-base font-semibold')}>{value}</dd>
    </div>
  );
}

function QuoteCard({ draft, now, onRefresh }: { draft: QuoteDraft; now: number; onRefresh: () => void }) {
  const q = draft.quote;
  const fee = q.fee;
  const left = Math.floor(((q.valid_until ?? 0) * 1000 - now) / 1000);
  const sat2kas = draft.request.swapType === 'sat2kas';
  return (
    <section aria-label="Quote" className="rounded-lg border bg-muted/30 p-4">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="font-semibold">Quote</h2>
        {left > 0 ? (
          <span className="flex items-center gap-1 text-xs text-muted-foreground" role="timer">
            <Timer className="size-3.5" aria-hidden /> valid for {duration(left)}
          </span>
        ) : (
          <Button type="button" variant="outline" size="sm" onClick={onRefresh}>
            <RefreshCw /> Expired: get a new quote
          </Button>
        )}
      </div>
      <dl className="divide-y">
        {sat2kas ? (
          <>
            <Row
              label="You pay"
              hint="plus your wallet's Lightning routing fee"
              value={formatSats(q.sat_amount)}
              strong
            />
            <Row label="The maker locks" value={`${formatKas(q.kas_amount)} KAS`} />
            <Row
              label="You receive about"
              hint="after the network fee of the claim transaction"
              value={`${formatKas(q.kas_amount - (fee?.kas_spend ?? 0))} KAS`}
              strong
            />
          </>
        ) : (
          <>
            <Row
              label="You send"
              hint="plus your wallet's network fee"
              value={`${formatKas(q.kas_amount)} KAS`}
              strong
            />
            <Row label="You receive" hint="on your Lightning invoice" value={formatSats(q.sat_amount)} strong />
          </>
        )}
        <Row label="Price" value={`${q.price} sats/KAS`} />
        {fee && (
          <Row
            label="Fees included"
            value={[
              fee.ln_fee ? `Lightning ${formatSats(fee.ln_fee)}` : null,
              sat2kas && fee.kas_fund ? `maker funding ${formatKas(fee.kas_fund)} KAS` : null,
              fee.kas_spend ? `${sat2kas ? 'your claim' : 'maker claim'} ${formatKas(fee.kas_spend)} KAS` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          />
        )}
      </dl>
    </section>
  );
}

function InvoiceField({
  draft,
  value,
  onChange,
  check,
  now,
}: {
  draft: QuoteDraft;
  value: string;
  onChange: (v: string) => void;
  check: { invoice: DecodedInvoice } | { error: string } | null;
  now: number;
}) {
  const id = useId();
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Lightning invoice</Label>
      <p className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
        In your Lightning wallet, create an invoice for exactly
        <span className="font-mono font-semibold text-foreground">{draft.quote.sat_amount} sats</span>
        <CopyButton value={String(draft.quote.sat_amount)} label="Copy the sat amount" />
        that expires in 60 minutes, then paste it here.
      </p>
      <Textarea
        id={id}
        rows={3}
        className="font-mono text-xs break-all"
        placeholder="lnbc…"
        value={value}
        aria-invalid={check !== null && 'error' in check}
        aria-describedby={`${id}-check`}
        onChange={(e) => onChange(e.target.value.trim())}
      />
      <p id={`${id}-check`} className="text-sm">
        {check && 'error' in check && <span className="text-destructive">{check.error}</span>}
        {check && 'invoice' in check && (
          <span className="flex items-center gap-1 text-success" data-invoice-check="ok">
            <CircleCheck className="size-4" aria-hidden /> {formatSats(check.invoice.amountSat ?? 0)}, expires in{' '}
            {duration(check.invoice.expiresAt - now / 1000)}
          </span>
        )}
      </p>
    </div>
  );
}

export function NewSwapPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const engine = useAtom(engineState);
  const tor = useAtom(torState);
  const node = useNodeState();
  const discovery = useDiscovery();
  const now = useNow();
  const makers = useMemo(() => discovery.makers.filter((m) => m.online && m.swapEndpoint), [discovery.makers]);

  const [makerKey, setMakerKey] = useState(params.get('maker') ?? '');
  const [direction, setDirection] = useState<SwapType>(params.get('direction') === 'kas2sat' ? 'kas2sat' : 'sat2kas');
  const [unit, setUnit] = useState<Unit>('kas');
  const [amount, setAmount] = useState('');
  const [address, setAddress] = useState('');
  const [invoice, setInvoice] = useState('');
  const [draft, setDraft] = useState<QuoteDraft | null>(null);
  const [busy, setBusy] = useState<'quote' | 'start' | null>(null);
  const [error, setError] = useState<{ kind: 'quote' | 'start'; text: string } | null>(null);

  const maker = makers.find((m) => m.pubkey === makerKey) ?? makers[0];

  /** Any change to the request drops the quote. */
  function changed<T>(set: (v: T) => void) {
    return (v: T) => {
      set(v);
      setDraft(null);
      setError(null);
    };
  }

  const range = maker ? offerRange(maker.offersRaw, direction) : null;
  const parsed = parseAmount(amount, unit);
  const amountError =
    parsed && 'error' in parsed ? parsed.error : parsed && maker ? rangeProblem(range, parsed.named) : null;
  const addressError = address && !isMainnetAddress(address) ? 'Not a Kaspa mainnet address (kaspa:…)' : null;
  const quoteExpired = draft ? (draft.quote.valid_until ?? 0) * 1000 <= now : false;

  let invoiceCheck: { invoice: DecodedInvoice } | { error: string } | null = null;
  if (engine && draft?.request.swapType === 'kas2sat' && invoice) {
    try {
      invoiceCheck = { invoice: engine.checkKas2SatInvoice(draft, invoice) };
    } catch (e) {
      invoiceCheck = { error: message(e) };
    }
  }

  const torOk = tor.status === 'reachable';
  const canQuote = !!engine && !!maker && torOk && !!parsed && !('error' in parsed) && !amountError && busy === null;
  const canStart =
    !!draft &&
    !quoteExpired &&
    !!address &&
    !addressError &&
    node.status === 'connected' &&
    busy === null &&
    (direction === 'sat2kas' || (invoiceCheck !== null && 'invoice' in invoiceCheck));

  async function getQuote(e?: FormEvent) {
    e?.preventDefault();
    if (!canQuote || !engine || !maker?.swapEndpoint || !parsed || 'error' in parsed) return;
    setBusy('quote');
    setError(null);
    setDraft(null);
    try {
      setDraft(
        await engine.quote(
          { pubkey: maker.pubkey, swapEndpoint: maker.swapEndpoint },
          { swapType: direction, named: parsed.named },
        ),
      );
    } catch (err) {
      setError({ kind: 'quote', text: message(err) });
    }
    setBusy(null);
  }

  async function start() {
    if (!canStart || !engine || !draft) return;
    setBusy('start');
    setError(null);
    try {
      const id =
        direction === 'sat2kas'
          ? await engine.startSat2Kas(draft, address)
          : await engine.startKas2Sat(draft, address, invoice);
      void navigate(`/swap/${id}`);
    } catch (err) {
      // The attempt is kept in the history as FAILED; nothing was at stake.
      setError({ kind: 'start', text: message(err) });
      setBusy(null);
    }
  }

  if (!engine) {
    return (
      <div className="flex items-center gap-2 text-muted-foreground">
        <Loader2 className="animate-spin" aria-hidden /> Loading your swaps…
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <h1 className="text-2xl font-semibold">New swap</h1>
      <TorAlert />
      {node.status !== 'connected' && (
        <Alert>
          <Server />
          <AlertTitle>Not connected to a Kaspa node yet</AlertTitle>
          <AlertDescription>
            You can ask for a quote; a swap starts once the node is connected (see the status bar, or{' '}
            <Link to="/settings" className="underline">
              Settings
            </Link>
            ).
          </AlertDescription>
        </Alert>
      )}

      <Card>
        <form onSubmit={(e) => void getQuote(e)} aria-label="Swap request">
          <CardHeader>
            <CardTitle>What do you want to swap?</CardTitle>
            <CardDescription>
              Swaps are atomic: the KAS sit in a contract that only the Lightning payment unlocks, and each side gets
              its funds back if the other does not follow through.
            </CardDescription>
          </CardHeader>
          <CardContent className="mt-4 space-y-5">
            <div className="space-y-2">
              <Label htmlFor="maker">Maker</Label>
              {makers.length === 0 ? (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" aria-hidden /> Looking for online makers…
                </p>
              ) : (
                <select
                  id="maker"
                  value={maker?.pubkey ?? ''}
                  onChange={(e) => changed(setMakerKey)(e.target.value)}
                  className="h-9 w-full rounded-md border border-input bg-background px-3 font-mono text-sm shadow-xs focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
                >
                  {makers.map((m) => (
                    <option key={m.pubkey} value={m.pubkey} data-endpoint={m.swapEndpoint ?? undefined}>
                      {shorten(m.pubkey, 8, 8)} · {shorten(m.swapEndpoint ?? '', 10, 6)}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="flex flex-wrap items-end gap-6">
              <div className="space-y-2">
                <Label id="direction-label">Direction</Label>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  aria-labelledby="direction-label"
                  value={direction}
                  onValueChange={(v) => v && changed(setDirection)(v as SwapType)}
                >
                  <ToggleGroupItem value="sat2kas" aria-label="LN → KAS">
                    <Zap /> LN → KAS
                  </ToggleGroupItem>
                  <ToggleGroupItem value="kas2sat" aria-label="KAS → LN">
                    <ArrowLeftRight /> KAS → LN
                  </ToggleGroupItem>
                </ToggleGroup>
              </div>
              <p className="pb-2 text-sm text-muted-foreground">
                {direction === 'sat2kas'
                  ? 'You pay a Lightning invoice and receive KAS.'
                  : 'You send KAS and receive a Lightning payment.'}
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="amount">
                {direction === 'sat2kas'
                  ? unit === 'kas'
                    ? 'KAS to receive'
                    : 'Sats to pay'
                  : unit === 'kas'
                    ? 'KAS to send'
                    : 'Sats to receive'}
              </Label>
              <div className="flex gap-2">
                <Input
                  id="amount"
                  inputMode="decimal"
                  className="font-mono"
                  value={amount}
                  aria-invalid={!!amountError}
                  aria-describedby="amount-hint"
                  onChange={(e) => changed(setAmount)(e.target.value.trim())}
                />
                <ToggleGroup
                  type="single"
                  variant="outline"
                  aria-label="Amount unit"
                  value={unit}
                  onValueChange={(v) => v && changed(setUnit)(v as Unit)}
                >
                  <ToggleGroupItem value="kas">KAS</ToggleGroupItem>
                  <ToggleGroupItem value="sat">sats</ToggleGroupItem>
                </ToggleGroup>
              </div>
              <p id="amount-hint" className={cn('text-xs', amountError ? 'text-destructive' : 'text-muted-foreground')}>
                {amountError ??
                  (range
                    ? `This maker swaps ${formatKas(range.minKas)}–${formatKas(range.maxKas)} KAS, around ${range.minPrice}–${range.maxPrice} sats/KAS.`
                    : maker
                      ? 'This maker has no offer in this direction.'
                      : '')}
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="address">
                {direction === 'sat2kas' ? 'Your KAS payout address' : 'Your KAS refund address'}
              </Label>
              <Input
                id="address"
                className="font-mono text-xs"
                placeholder="kaspa:…"
                value={address}
                aria-invalid={!!addressError}
                aria-describedby="address-hint"
                onChange={(e) => setAddress(e.target.value.trim())}
              />
              <p
                id="address-hint"
                className={cn('text-xs', addressError ? 'text-destructive' : 'text-muted-foreground')}
              >
                {addressError ??
                  (direction === 'sat2kas'
                    ? 'The KAS are sent here when the swap completes.'
                    : 'If the maker does not pay, your KAS come back here after the invoice expires.')}
              </p>
            </div>
          </CardContent>
          <CardFooter className="mt-4 justify-end">
            <Button type="submit" variant={draft ? 'outline' : 'default'} disabled={!canQuote}>
              {busy === 'quote' ? <Loader2 className="animate-spin" /> : <RefreshCw />}
              {busy === 'quote' ? 'Asking the maker…' : draft ? 'Ask again' : 'Get quote'}
            </Button>
          </CardFooter>
        </form>
      </Card>

      {error && (
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertTitle>{error.kind === 'start' ? 'The swap did not start' : 'No quote'}</AlertTitle>
          <AlertDescription>{error.text}</AlertDescription>
        </Alert>
      )}

      {draft && (
        <Card>
          <CardContent className="space-y-5">
            <QuoteCard draft={draft} now={now} onRefresh={() => void getQuote()} />
            {direction === 'kas2sat' && (
              <>
                <Separator />
                <InvoiceField draft={draft} value={invoice} onChange={setInvoice} check={invoiceCheck} now={now} />
              </>
            )}
            <Alert>
              <Info />
              <AlertDescription>
                {direction === 'sat2kas'
                  ? 'Next: the maker locks the KAS in a contract. Once it confirms, the app shows the invoice to pay.'
                  : 'Next: the app shows the contract address and the exact amount to send from your wallet.'}{' '}
                Nothing is paid or sent before then.
              </AlertDescription>
            </Alert>
          </CardContent>
          <CardFooter className="justify-end gap-2">
            {!address && <span className="text-sm text-muted-foreground">Enter your address above to start.</span>}
            <Button onClick={() => void start()} disabled={!canStart}>
              {busy === 'start' ? <Loader2 className="animate-spin" /> : <Zap />}
              {busy === 'start' ? 'Opening the contract…' : 'Start swap'}
            </Button>
          </CardFooter>
        </Card>
      )}
    </div>
  );
}
