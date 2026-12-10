import { Link } from 'react-router';
import { History, Loader2, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { StatusBadge } from '@/components/swap/StatusBadge';
import { DIRECTION_LABEL } from '@/components/swap/direction';
import { LIVE } from '@/core/swap/status';
import { formatSompi } from '@/core/units';
import { useNow } from '@/hooks/use-now';
import { dateTime, formatSats } from '@/lib/format';
import { swapView } from '@/lib/swap-view';
import { useAtom } from '@/services/atom';
import { engineState, useSwaps } from '@/services/swap-service';

export function SwapsPage() {
  const engine = useAtom(engineState);
  const { records, events } = useSwaps();
  const now = useNow(5000);
  // Live swaps first, then the newest.
  const sorted = [...records].sort(
    (a, b) => Number(LIVE.has(b.status)) - Number(LIVE.has(a.status)) || b.createdAt - a.createdAt,
  );

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Swaps</h1>
        <Button asChild>
          <Link to="/swap/new">
            <Plus /> New swap
          </Link>
        </Button>
      </div>
      <Card>
        <CardContent>
          {!engine ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden /> Loading your swaps…
            </p>
          ) : sorted.length === 0 ? (
            <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <History className="size-4" aria-hidden /> No swaps yet.
            </p>
          ) : (
            <Table aria-label="Swaps">
              <TableHeader>
                <TableRow>
                  <TableHead>Started</TableHead>
                  <TableHead>Direction</TableHead>
                  <TableHead className="text-right">Lightning</TableHead>
                  <TableHead className="text-right">Kaspa</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>
                    <span className="sr-only">Open</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sorted.map((r) => (
                  <TableRow key={r.id} data-swap-id={r.id}>
                    <TableCell className="text-sm">{dateTime(r.createdAt)}</TableCell>
                    <TableCell>{DIRECTION_LABEL[r.direction]}</TableCell>
                    <TableCell className="text-right font-mono text-sm">{formatSats(r.satLock)}</TableCell>
                    <TableCell className="text-right font-mono text-sm">
                      {formatSompi(BigInt(r.kasLockSompi))} KAS
                    </TableCell>
                    <TableCell>
                      <StatusBadge view={swapView(r, events[r.id], now)} />
                    </TableCell>
                    <TableCell className="text-right">
                      <Button asChild variant="outline" size="sm">
                        <Link to={`/swap/${r.id}`} aria-label={`Open the swap started ${dateTime(r.createdAt)}`}>
                          Open
                        </Link>
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
