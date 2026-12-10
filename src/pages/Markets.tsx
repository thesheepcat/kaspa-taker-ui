import { Clock, Loader2, Radio, Zap } from 'lucide-react';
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
import { ago, shorten } from '@/lib/format';

export function MarketsPage() {
  const p2p = useDiscovery();
  const online = p2p.makers.filter((m) => m.online).length;
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Markets</h1>
        <p className="text-sm text-muted-foreground">
          Makers found on the satkas peer-to-peer network. Pick one to swap Lightning sats and KAS with it.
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
            <Table aria-label="Makers">
              <TableHeader>
                <TableRow>
                  <TableHead>Status</TableHead>
                  <TableHead>Maker key</TableHead>
                  <TableHead>Onion address</TableHead>
                  <TableHead>Last seen</TableHead>
                  <TableHead>Found via</TableHead>
                  <TableHead className="text-right">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {p2p.makers.map((m) => (
                  <TableRow key={m.pubkey} data-pubkey={m.pubkey}>
                    <TableCell>
                      {m.online ? (
                        <Badge className="bg-success text-success-foreground">Online</Badge>
                      ) : (
                        <Badge variant="secondary">Offline</Badge>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      <Tooltip>
                        <TooltipTrigger>{shorten(m.pubkey)}</TooltipTrigger>
                        <TooltipContent className="font-mono">{m.pubkey}</TooltipContent>
                      </Tooltip>
                      <CopyButton value={m.pubkey} label="Copy maker key" />
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {m.swapEndpoint ? (
                        <>
                          {shorten(m.swapEndpoint, 10, 12)}
                          <CopyButton value={m.swapEndpoint} label="Copy onion address" />
                        </>
                      ) : (
                        '—'
                      )}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">{ago(m.lastSeen)}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {m.source === 'seed' ? 'Seed node' : 'Peer gossip'}
                    </TableCell>
                    <TableCell className="text-right">
                      {m.online && m.swapEndpoint ? (
                        <Button asChild size="sm">
                          <Link to={`/swap/new?maker=${m.pubkey}`}>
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
          )}
        </CardContent>
      </Card>
    </div>
  );
}
