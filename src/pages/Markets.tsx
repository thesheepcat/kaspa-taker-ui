import { Clock, Loader2, Radio, Zap } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { CopyButton } from '@/components/common/CopyButton';
import { TorAlert } from '@/components/common/TorAlert';
import { useDiscovery } from '@/services/discovery-service';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { DIRECTION_LABEL } from '@/components/swap/direction';
import { offerRange, type OfferRange } from '@/core/p2p/offers';
import type { SwapType } from '@/core/protocol/schemas';
import { ago, formatKas, shorten } from '@/lib/format';

export function MarketsPage() {
  const p2p = useDiscovery();
  const online = p2p.makers.filter((m) => m.online).length;
  const [side, setSide] = useState<SwapType>('sat2kas');
  // Best price first (lowest for LN → KAS, highest for KAS → LN); makers without offers on this side, then offline ones, last.
  const better = (a: number, b: number) => (side === 'sat2kas' ? a - b : b - a);
  const priceOf = (r: OfferRange) => (side === 'sat2kas' ? r.minPrice : r.maxPrice);
  const rows = p2p.makers
    .map((m) => ({ m, range: offerRange(m.offersRaw, side) }))
    .sort(
      (a, b) =>
        Number(b.m.online) - Number(a.m.online) ||
        Number(!!b.range) - Number(!!a.range) ||
        (a.range && b.range ? better(priceOf(a.range), priceOf(b.range)) : 0) ||
        b.m.lastSeen - a.m.lastSeen,
    );
  const top = rows.find((r) => r.m.online && r.m.swapEndpoint && r.range);
  const best = top?.m.pubkey;
  const bestPrice = top?.range ? priceOf(top.range) : undefined;
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Markets</h1>
        <p className="text-sm text-muted-foreground">
          Makers and their offers. Compare prices and amount limits, then pick one to swap with.
        </p>
      </div>
      <TorAlert />
      {p2p.clockSkewSuspected && (
        <Alert>
          <Clock />
          <AlertTitle>Your system clock may be wrong</AlertTitle>
          <AlertDescription>
            Makers' announcements arrive but look older than a minute. Turn on automatic time synchronization.
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Radio className="size-4" /> Makers
          </CardTitle>
          <CardDescription>
            {online} online · {p2p.makers.length} known
            {p2p.connecting > 0 && ' · connecting through Tor…'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {p2p.makers.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-10 text-sm text-muted-foreground" role="status">
              {p2p.connecting > 0 ? (
                <>
                  <Loader2 className="animate-spin" />
                  Looking for makers. Tor connections can take up to a minute.
                </>
              ) : (
                <>No makers found yet. Check that Tor is running and the seed nodes in Settings.</>
              )}
            </div>
          ) : (
            <>
              <div className="mb-4 flex flex-wrap items-center gap-3">
                <ToggleGroup
                  type="single"
                  variant="outline"
                  aria-label="Swap direction"
                  value={side}
                  onValueChange={(v) => v && setSide(v as SwapType)}
                >
                  <ToggleGroupItem value="sat2kas">LN → KAS</ToggleGroupItem>
                  <ToggleGroupItem value="kas2sat">KAS → LN</ToggleGroupItem>
                </ToggleGroup>
                <p className="text-xs text-muted-foreground">
                  {side === 'sat2kas'
                    ? 'You pay sats and receive KAS: a lower price is better.'
                    : 'You lock KAS and receive sats: a higher price is better.'}{' '}
                  Advertised prices are rounded; the quote has the exact one.
                </p>
              </div>
              <Table aria-label="Makers">
                <TableHeader>
                  <TableRow>
                    <TableHead>Maker</TableHead>
                    <TableHead className="text-right">Price (sats/KAS)</TableHead>
                    <TableHead className="text-right">Amount (KAS)</TableHead>
                    <TableHead className="text-right">
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map(({ m, range }) => (
                    <TableRow key={m.pubkey} data-pubkey={m.pubkey} className={m.online ? '' : 'opacity-60'}>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          {m.online ? (
                            <Badge className="bg-success text-success-foreground">Online</Badge>
                          ) : (
                            <Badge variant="secondary">Offline</Badge>
                          )}
                          <span className="font-mono text-xs">
                            <Tooltip>
                              <TooltipTrigger>{shorten(m.pubkey)}</TooltipTrigger>
                              <TooltipContent className="font-mono">{m.pubkey}</TooltipContent>
                            </Tooltip>
                            <CopyButton value={m.pubkey} label="Copy maker key" />
                          </span>
                        </div>
                        <div className="mt-1 font-mono text-xs text-muted-foreground">
                          {m.swapEndpoint ? (
                            <>
                              {shorten(m.swapEndpoint, 10, 12)}
                              <CopyButton value={m.swapEndpoint} label="Copy onion address" />
                            </>
                          ) : (
                            'No Tor swap address'
                          )}
                          <span className="ml-2 font-sans">· seen {ago(m.lastSeen)}</span>
                        </div>
                      </TableCell>
                      {range ? (
                        <>
                          <TableCell className="text-right align-top font-mono text-sm tabular-nums">
                            {range.tiers.map((t, i) => (
                              <div key={i} className="flex items-center justify-end gap-2 leading-7">
                                {m.pubkey === best && t.price === bestPrice && (
                                  <Badge variant="outline" className="border-success text-success">
                                    Best
                                  </Badge>
                                )}
                                {t.price.toLocaleString('en-US')}
                              </div>
                            ))}
                          </TableCell>
                          <TableCell className="text-right align-top font-mono text-sm tabular-nums">
                            {range.tiers.map((t, i) => (
                              <div key={i} className="leading-7">
                                {formatKas(t.min_amount)} – {formatKas(t.max_amount)}
                              </div>
                            ))}
                          </TableCell>
                        </>
                      ) : (
                        <TableCell colSpan={2} className="text-right text-xs text-muted-foreground">
                          {m.directions?.includes(side) && m.prices === 'pending'
                            ? 'Fetching prices…'
                            : m.directions?.includes(side) && m.prices === 'unavailable'
                              ? m.swapEndpoint
                                ? 'Prices unavailable: the maker did not answer'
                                : 'No Tor swap address: cannot ask for prices'
                              : `No ${DIRECTION_LABEL[side]} offers`}
                        </TableCell>
                      )}
                      <TableCell className="text-right align-top">
                        {m.online && m.swapEndpoint && range ? (
                          <Button asChild size="sm">
                            <Link to={`/swap/new?maker=${m.pubkey}&direction=${side}`}>
                              <Zap /> Swap
                            </Link>
                          </Button>
                        ) : (
                          <Button size="sm" disabled>
                            <Zap /> Swap
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
