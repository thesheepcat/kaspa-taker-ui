import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { CircleCheck, Eye, Info, Loader2, ShieldAlert, Timer, TriangleAlert, Undo2, X, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { CopyButton } from '@/components/common/CopyButton';
import { ExplorerLink } from '@/components/common/ExplorerLink';
import { QrCode } from '@/components/common/QrCode';
import { Stepper } from '@/components/common/Stepper';
import { StatusBadge } from '@/components/swap/StatusBadge';
import { DIRECTION_LABEL } from '@/components/swap/direction';
import { FUNDING_DEADLINE_MARGIN_S, REFUND_GRACE_MS } from '@/core/swap/constants';
import type { SwapRecord } from '@/core/swap/record';
import type { SwapEvent } from '@/core/swap/status';
import { formatSompi } from '@/core/units';
import { kaspa } from '@/core/wasm';
import { useNow } from '@/hooks/use-now';
import { clock, dateTime, duration, formatKas, formatSats, shorten } from '@/lib/format';
import { swapView, type Phase } from '@/lib/swap-view';
import { useAtom } from '@/services/atom';
import { settingsState } from '@/services/settings-service';
import { swapEngine, useSwaps } from '@/services/swap-service';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Field({
  label,
  value,
  copy,
  mono = true,
}: {
  label: string;
  value: ReactNode;
  copy?: string;
  mono?: boolean;
}) {
  return (
    <div className="space-y-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={`flex items-center gap-1 text-sm break-all ${mono ? 'font-mono' : ''}`} data-value={copy}>
        <span className="min-w-0">{value}</span>
        {copy && <CopyButton value={copy} label={`Copy ${label.toLowerCase()}`} />}
      </dd>
    </div>
  );
}

function Deadline({ label, at, now }: { label: string; at: number; now: number }) {
  const left = (at - now) / 1000;
  return (
    <p className="flex items-center gap-2 text-sm" role="timer">
      <Timer className="size-4 text-muted-foreground" aria-hidden />
      {label} <span className="font-semibold">{clock(at)}</span>
      <span className="text-muted-foreground">({left > 0 ? `in ${duration(left)}` : 'passed'})</span>
    </p>
  );
}

function Working({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-center gap-2 text-sm">
      <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden /> {children}
    </p>
  );
}

function PreimageForm({ r }: { r: SwapRecord }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const value = text.trim().toLowerCase();
  const wellFormed = /^[0-9a-f]{64}$/.test(value);
  const matches = wellFormed && kaspa.sha256FromBinary(value) === r.paymentHash;
  const hint = !value
    ? 'Your wallet shows it after the payment (also called payment proof or secret): 64 characters, 0–9 and a–f.'
    : !wellFormed
      ? 'A preimage is 64 characters, 0–9 and a–f.'
      : matches
        ? 'This is the preimage of the swap invoice.'
        : 'This preimage does not belong to this invoice.';

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!matches) return;
    setBusy(true);
    try {
      await swapEngine().submitPreimage(r.id, value);
      toast.success('Preimage accepted: claiming your KAS');
    } catch (err) {
      toast.error('Preimage not accepted', { description: message(err) });
    }
    setBusy(false);
  }

  return (
    <form onSubmit={(e) => void submit(e)} aria-label="Preimage" className="space-y-2">
      <Label htmlFor="preimage">2. Paste the payment preimage</Label>
      <div className="flex gap-2">
        <Input
          id="preimage"
          className="font-mono text-xs"
          autoComplete="off"
          spellCheck={false}
          value={text}
          aria-invalid={!!value && !matches}
          aria-describedby="preimage-hint"
          onChange={(e) => setText(e.target.value)}
        />
        <Button type="submit" disabled={!matches || busy}>
          {busy ? <Loader2 className="animate-spin" /> : <CircleCheck />} Claim my KAS
        </Button>
      </div>
      <p
        id="preimage-hint"
        className={`text-xs ${value && !matches ? 'text-destructive' : matches ? 'text-success' : 'text-muted-foreground'}`}
      >
        {hint}
      </p>
    </form>
  );
}

export function ActionPanel({
  r,
  ev,
  phase,
  now,
}: {
  r: SwapRecord;
  ev: SwapEvent | undefined;
  phase: Phase;
  now: number;
}) {
  const { minDaaConfirmations } = useAtom(settingsState);
  const lock = BigInt(r.kasLockSompi);
  const kas = formatSompi(lock);
  const funded = ev?.funded ?? 0n;

  switch (phase) {
    case 'starting':
      return <Working>Asking the maker to open the contract…</Working>;

    case 'maker_funding':
      return (
        <div className="space-y-3">
          <Working>
            Waiting for the maker to lock <span className="font-mono">{kas} KAS</span> in the contract
            {funded > 0n && ` (${formatSompi(funded)} KAS seen)`}.
          </Working>
          <p className="text-sm text-muted-foreground">
            Do not pay anything yet: the invoice appears here once the KAS are locked and confirmed.
          </p>
          <Deadline label="The maker must fund before" at={r.timelockMs} now={now} />
        </div>
      );

    case 'confirmations': {
      const remaining = ev?.daaRemaining ?? minDaaConfirmations;
      const done = Math.max(0, minDaaConfirmations - remaining);
      return (
        <div className="space-y-3">
          <p className="text-sm">
            The maker locked <span className="font-mono">{kas} KAS</span>. Waiting for {minDaaConfirmations}{' '}
            confirmations before you pay, so the deposit cannot be undone.
          </p>
          <Progress value={(done / minDaaConfirmations) * 100} aria-label="Confirmations" />
          <p className="text-xs text-muted-foreground">
            {done} of {minDaaConfirmations} · about {duration(remaining / 10)} left
          </p>
        </div>
      );
    }

    case 'pay':
      return (
        <div className="space-y-5">
          {ev?.error && (
            <Alert variant="destructive">
              <TriangleAlert />
              <AlertDescription>{ev.error}</AlertDescription>
            </Alert>
          )}
          <div className="flex flex-wrap gap-6">
            <QrCode value={`lightning:${r.invoice}`} label="QR code of the Lightning invoice" />
            <div className="min-w-0 flex-1 space-y-3">
              <p className="font-medium">
                1. Pay <span className="font-mono">{formatSats(r.satLock)}</span> with your Lightning wallet
              </p>
              <dl>
                <Field label="Lightning invoice" value={shorten(r.invoice, 24, 12)} copy={r.invoice} />
              </dl>
              <Deadline label="Pay before" at={r.timelockMs} now={now} />
              <p className="text-xs text-muted-foreground">
                The KAS stay locked for you until then: the payment reveals the secret that unlocks them.
              </p>
            </div>
          </div>
          <PreimageForm r={r} />
        </div>
      );

    case 'do_not_pay':
      return (
        <Alert variant="destructive">
          <ShieldAlert />
          <AlertTitle>Do not pay this invoice</AlertTitle>
          <AlertDescription>
            {ev?.error ?? 'Too little time is left to pay safely.'} The maker gets its KAS back when the invoice
            expires; nothing of yours is at stake.
          </AlertDescription>
        </Alert>
      );

    case 'user_funding': {
      const fundBy = r.timelockMs - FUNDING_DEADLINE_MARGIN_S * 1000;
      const uri = `${r.p2shAddress}?amount=${kas}`;
      return (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-6">
            <QrCode value={uri} label="QR code of the contract address and amount" />
            <div className="min-w-0 flex-1 space-y-3">
              <p className="font-medium">Send exactly this amount to the contract address from your Kaspa wallet</p>
              <dl className="space-y-3">
                <Field label="Amount (KAS)" value={kas} copy={kas} />
                <Field label="Contract address" value={r.p2shAddress} copy={r.p2shAddress} />
              </dl>
              <Deadline label="Fund before" at={fundBy} now={now} />
              {funded > 0n && funded < lock && (
                <p className="text-sm text-warning">
                  {formatSompi(funded)} of {kas} KAS received: send the rest ({formatSompi(lock - funded)} KAS).
                </p>
              )}
            </div>
          </div>
          <Alert>
            <Info />
            <AlertDescription>
              Send it in one transaction if you can. Do not fund after the deadline: the maker may no longer pay, and
              late funds are only refunded after the invoice expires ({clock(r.timelockMs + REFUND_GRACE_MS)}).
            </AlertDescription>
          </Alert>
        </div>
      );
    }

    case 'funding_closed':
      return (
        <Alert variant="destructive">
          <ShieldAlert />
          <AlertTitle>Do not send KAS to this contract any more</AlertTitle>
          <AlertDescription>
            The time to fund it has passed, so the maker may not pay the invoice in time.{' '}
            {funded > 0n
              ? `The ${formatSompi(funded)} KAS already in it are refunded to your refund address after ${clock(r.timelockMs + REFUND_GRACE_MS)}.`
              : 'Nothing of yours is in it; you can cancel the swap.'}
          </AlertDescription>
        </Alert>
      );

    case 'redeeming':
      return (
        <div className="space-y-2">
          <Working>Preimage saved. Sending the transaction that claims your KAS…</Working>
          {ev?.error && <p className="text-sm text-warning">{ev.error}</p>}
        </div>
      );

    case 'maker_paying':
      return (
        <div className="space-y-3">
          {funded > 0n && funded < lock ? (
            <Working>
              The contract holds <span className="font-mono">{formatSompi(funded)}</span> of{' '}
              <span className="font-mono">{kas} KAS</span>: the maker will not pay a partly funded contract.
            </Working>
          ) : (
            <Working>
              The contract holds your <span className="font-mono">{kas} KAS</span>. Waiting for the maker to pay your
              invoice and claim them.
            </Working>
          )}
          <p className="text-sm text-muted-foreground">
            If the maker does not pay, the app refunds your KAS to{' '}
            <span className="font-mono">{shorten(r.refundAddress ?? '', 12, 8)}</span> after{' '}
            {clock(r.timelockMs + REFUND_GRACE_MS)}.
          </p>
        </div>
      );

    case 'refunding':
      return (
        <div className="space-y-2">
          <p className="flex items-center gap-2 text-sm">
            <Undo2 className="size-4" aria-hidden /> The maker did not claim the contract: refunding your KAS to your
            refund address.
          </p>
          {r.spendTxid && (
            <ExplorerLink kind="tx" id={r.spendTxid}>
              Refund transaction
            </ExplorerLink>
          )}
          {ev?.daaRemaining !== undefined && (
            <p className="text-xs text-muted-foreground">{ev.daaRemaining} confirmations to go</p>
          )}
          {ev?.error && <p className="text-sm text-warning">{ev.error}</p>}
        </div>
      );

    case 'settling':
      return (
        <div className="space-y-2">
          <Working>Your KAS are on the way. Waiting for the transaction to confirm…</Working>
          {r.spendTxid && (
            <ExplorerLink kind="tx" id={r.spendTxid}>
              Claim transaction
            </ExplorerLink>
          )}
          {ev?.daaRemaining !== undefined && (
            <p className="text-xs text-muted-foreground">{ev.daaRemaining} confirmations to go</p>
          )}
        </div>
      );

    case 'completed':
      return (
        <Alert className="border-success">
          <CircleCheck className="text-success" />
          <AlertTitle>Swap completed</AlertTitle>
          <AlertDescription>
            {r.direction === 'sat2kas' ? (
              <>
                About {formatKas(Number(kas) - (r.quote.fee?.kas_spend ?? 0))} KAS were sent to your payout address.{' '}
                {r.spendTxid && (
                  <ExplorerLink kind="tx" id={r.spendTxid}>
                    Claim transaction
                  </ExplorerLink>
                )}
              </>
            ) : (
              <>The maker claimed the KAS, so it paid your invoice: your Lightning wallet shows the payment.</>
            )}
          </AlertDescription>
        </Alert>
      );

    case 'refunded':
      return (
        <Alert>
          <Undo2 />
          <AlertTitle>Refunded</AlertTitle>
          <AlertDescription>
            Your KAS went back to your refund address.{' '}
            {r.spendTxid && (
              <ExplorerLink kind="tx" id={r.spendTxid}>
                Refund transaction
              </ExplorerLink>
            )}
          </AlertDescription>
        </Alert>
      );

    case 'expired':
    case 'failed':
      return (
        <Alert variant="destructive">
          <X />
          <AlertTitle>{phase === 'failed' ? 'The swap failed' : 'The swap expired'}</AlertTitle>
          <AlertDescription>{r.error ?? 'No funds of yours are involved.'}</AlertDescription>
        </Alert>
      );
  }
}

function CancelButton({ r, phase }: { r: SwapRecord; phase: Phase }) {
  const [busy, setBusy] = useState(false);
  async function cancel() {
    setBusy(true);
    try {
      await swapEngine().cancel(r.id);
      toast.success('Swap cancelled');
    } catch (err) {
      toast.error('Not cancelled', { description: message(err) });
    }
    setBusy(false);
  }
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="outline" disabled={busy}>
          <X /> Cancel swap
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Cancel this swap?</AlertDialogTitle>
          <AlertDialogDescription>
            {r.direction === 'sat2kas'
              ? phase === 'pay'
                ? 'Only cancel if you have NOT paid the invoice. If you paid it, paste the preimage instead, or you lose the KAS.'
                : 'The maker gets its KAS back when the invoice expires. You have paid nothing.'
              : 'Only possible while the contract is empty. Do not send KAS to it afterwards.'}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep the swap</AlertDialogCancel>
          <AlertDialogAction onClick={() => void cancel()}>Cancel swap</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function RecoveryDialog({ r }: { r: SwapRecord }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          <Eye /> Recovery details
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Recovery details</DialogTitle>
          <DialogDescription>
            Everything needed to spend the contract without this app. The private key controls your side of the
            contract: never share it.
          </DialogDescription>
        </DialogHeader>
        <dl className="max-h-[60vh] space-y-3 overflow-y-auto pr-2">
          <Field label="Contract address" value={r.p2shAddress ?? '—'} copy={r.p2shAddress} />
          <Field label="Contract script" value={r.contractHex ?? '—'} copy={r.contractHex} />
          <Field label="Your contract private key" value={r.contractPrivKey} copy={r.contractPrivKey} />
          <Field label="Your contract address" value={r.contractAddress} copy={r.contractAddress} />
          <Field label="Maker address" value={r.counterpartyAddress ?? '—'} copy={r.counterpartyAddress} />
          <Field label="Payment hash" value={r.paymentHash} copy={r.paymentHash} />
          {r.secret && <Field label="Preimage" value={r.secret} copy={r.secret} />}
          <Field label="Lock time" value={`${r.timelockMs} ms (${dateTime(r.timelockMs)})`} mono={false} />
          <Field label="Lightning invoice" value={r.invoice} copy={r.invoice} />
          {r.spendTxJson && (
            <Field label="Last spend transaction (JSON)" value={shorten(r.spendTxJson, 60, 20)} copy={r.spendTxJson} />
          )}
        </dl>
      </DialogContent>
    </Dialog>
  );
}

export function SwapDetailPage() {
  const { id } = useParams();
  const snapshot = useSwaps();
  const now = useNow();
  const r = snapshot.records.find((x) => x.id === id);

  if (!r) {
    return (
      <div className="mx-auto max-w-4xl space-y-4">
        <h1 className="text-2xl font-semibold">Swap</h1>
        <p className="text-muted-foreground">
          This swap is not in your vault.{' '}
          <Link to="/swaps" className="underline">
            See all swaps
          </Link>
        </p>
      </div>
    );
  }

  const ev = snapshot.events[r.id];
  const view = swapView(r, ev, now);
  const cancellable = swapEngine().canCancel(r.id);
  const live = !['completed', 'refunded', 'expired', 'failed'].includes(view.phase);
  const kas = formatSompi(BigInt(r.kasLockSompi));

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold">
            <Zap className="size-5 text-link" aria-hidden /> {DIRECTION_LABEL[r.direction]} swap
          </h1>
          <p className="text-sm text-muted-foreground">
            {r.direction === 'sat2kas'
              ? `${formatSats(r.satLock)} → ${kas} KAS`
              : `${kas} KAS → ${formatSats(r.satLock)}`}{' '}
            · started {dateTime(r.createdAt)}
          </p>
        </div>
        <StatusBadge view={view} />
      </div>

      <Card>
        <CardContent className="pt-2">
          <Stepper steps={view.steps} label="Swap progress" />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{view.headline}</CardTitle>
          {live && (
            <CardDescription>
              Keep the app open until the swap completes. If it closes, the swap continues when you unlock the vault
              again.
            </CardDescription>
          )}
        </CardHeader>
        <CardContent className="mt-4 space-y-4" aria-live="polite">
          <section aria-label="Current step">
            <ActionPanel r={r} ev={ev} phase={view.phase} now={now} />
          </section>
          {ev?.error && !['pay', 'redeeming', 'refunding', 'do_not_pay'].includes(view.phase) && live && (
            <p className="flex items-center gap-2 text-sm text-warning">
              <TriangleAlert className="size-4" aria-hidden /> {ev.error}
            </p>
          )}
          {cancellable && (
            <div className="flex justify-end">
              <CancelButton r={r} phase={view.phase} />
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>Details</CardTitle>
          <RecoveryDialog r={r} />
        </CardHeader>
        <CardContent className="mt-4">
          <dl className="grid gap-4 sm:grid-cols-2">
            <Field label="Kaspa locked" value={`${kas} KAS`} mono={false} />
            <Field label="Lightning" value={formatSats(r.satLock)} mono={false} />
            <Field label="Price" value={`${r.price} sats/KAS`} mono={false} />
            <Field label="Invoice expires" value={dateTime(r.timelockMs)} mono={false} />
            {r.p2shAddress && (
              <Field
                label="Contract"
                value={
                  <ExplorerLink kind="address" id={r.p2shAddress}>
                    {shorten(r.p2shAddress, 14, 8)}
                  </ExplorerLink>
                }
                copy={r.p2shAddress}
              />
            )}
            {r.payoutAddress && (
              <Field label="Payout address" value={shorten(r.payoutAddress, 14, 8)} copy={r.payoutAddress} />
            )}
            {r.refundAddress && (
              <Field label="Refund address" value={shorten(r.refundAddress, 14, 8)} copy={r.refundAddress} />
            )}
            <Field label="Maker" value={shorten(r.maker.pubkey, 10, 10)} copy={r.maker.pubkey} />
          </dl>
        </CardContent>
      </Card>

      <details className="rounded-lg border bg-card p-4 text-sm">
        <summary className="cursor-pointer font-medium">Event log ({r.events.length})</summary>
        <ol className="mt-3 space-y-1 font-mono text-xs">
          {r.events
            .slice()
            .reverse()
            .map((e, i) => (
              <li key={i} className="flex gap-3">
                <span className="text-muted-foreground">{dateTime(e.at)}</span>
                <span>{e.status}</span>
                {e.message && <span className="text-muted-foreground">{e.message}</span>}
              </li>
            ))}
        </ol>
      </details>
    </div>
  );
}
