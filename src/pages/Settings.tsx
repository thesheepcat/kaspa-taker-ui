import { useState, type FormEvent } from 'react';
import { Download, KeyRound, Loader2, Monitor, Moon, RefreshCw, ShieldAlert, ShieldCheck, Sun } from 'lucide-react';
import { useTheme } from 'next-themes';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { PasswordInput } from '@/components/common/PasswordInput';
import { useDiscovery } from '@/services/discovery-service';
import { DEFAULT_SEEDS, DEFAULT_SETTINGS, ONION_P2P_ENDPOINT, TOR_HOST, type Settings } from '@/core/settings';
import { MIN_PASSWORD_LENGTH, WrongPassword } from '@/core/vault/vault';
import { useAtom } from '@/services/atom';
import { settingsState, updateSettings } from '@/services/settings-service';
import { checkTor, torState } from '@/services/tor-service';
import { testNode, useNodeState } from '@/services/chain-service';
import type { NodeConfig } from '@/core/chain/rpc-chain-client';
import { changeVaultPassword, exportVault } from '@/services/vault-service';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function TorCard() {
  const settings = useAtom(settingsState);
  const tor = useAtom(torState);
  const [host, setHost] = useState(settings.tor.host);
  const [port, setPort] = useState(String(settings.tor.port));
  const [busy, setBusy] = useState(false);
  const portNum = Number(port);
  const valid = TOR_HOST.test(host) && Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    try {
      await updateSettings({ tor: { host, port: portNum } });
      const result = await checkTor();
      if (result.status === 'reachable') toast.success('Tor is reachable');
      else toast.error('Tor is not reachable', { description: result.error });
    } catch (err) {
      toast.error('Could not save', { description: message(err) });
    }
    setBusy(false);
  }

  return (
    <Card>
      <form onSubmit={(e) => void submit(e)} aria-label="Tor">
        <CardHeader>
          <CardTitle>Tor</CardTitle>
          <CardDescription>
            Makers are reached only through this SOCKS5 proxy. The Tor service listens on 9050, Tor Browser on 9150.
          </CardDescription>
        </CardHeader>
        <CardContent className="mt-4 grid grid-cols-[1fr_8rem] gap-4">
          <div className="space-y-2">
            <Label htmlFor="tor-host">SOCKS host</Label>
            <Input id="tor-host" value={host} onChange={(e) => setHost(e.target.value.trim())} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="tor-port">Port</Label>
            <Input id="tor-port" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.trim())} />
          </div>
        </CardContent>
        <CardFooter className="mt-4 justify-between">
          <div role="status" className="flex items-center gap-2 text-sm">
            {tor.status === 'reachable' && (
              <>
                <ShieldCheck className="size-4 text-success" /> Reachable
              </>
            )}
            {tor.status === 'unreachable' && (
              <>
                <ShieldAlert className="size-4 text-destructive" /> Not reachable
              </>
            )}
          </div>
          <Button type="submit" disabled={!valid || busy}>
            {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />}
            Save and test
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

const NODE_URL = /^wss?:\/\/.+/;

function NodeCard() {
  const settings = useAtom(settingsState);
  const node = useNodeState();
  const custom = settings.node.kind === 'custom' ? settings.node : null;
  const [kind, setKind] = useState<NodeConfig['kind']>(settings.node.kind);
  const [url, setUrl] = useState(custom?.url ?? '');
  const [encoding, setEncoding] = useState<'borsh' | 'json'>(custom?.encoding ?? 'borsh');
  const [busy, setBusy] = useState(false);
  const valid = kind === 'resolver' || NODE_URL.test(url);
  const config: NodeConfig = kind === 'resolver' ? { kind } : { kind, url, encoding };

  async function test() {
    setBusy(true);
    const state = await testNode(config);
    if (state.status === 'connected') {
      toast.success('The node works', {
        description: `${state.url ?? ''} · version ${state.serverVersion ?? '?'} · synced, UTXO index`,
      });
    } else {
      toast.error('The node cannot be used', { description: state.error ?? 'No connection' });
    }
    setBusy(false);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    try {
      await updateSettings({ node: config });
      toast.success('Node saved; reconnecting');
    } catch (err) {
      toast.error('Could not save', { description: message(err) });
    }
  }

  return (
    <Card>
      <form onSubmit={(e) => void submit(e)} aria-label="Kaspa node">
        <CardHeader>
          <CardTitle>Kaspa node</CardTitle>
          <CardDescription>
            Used to watch contracts and send redeems and refunds. The public Resolver picks a community node; your own
            node (mainnet, synced, started with --utxoindex) is more private.
          </CardDescription>
        </CardHeader>
        <CardContent className="mt-4 space-y-4">
          <ToggleGroup
            type="single"
            variant="outline"
            aria-label="Node source"
            value={kind}
            onValueChange={(v) => v && setKind(v as NodeConfig['kind'])}
          >
            <ToggleGroupItem value="resolver">Public Resolver</ToggleGroupItem>
            <ToggleGroupItem value="custom">My node</ToggleGroupItem>
          </ToggleGroup>
          {kind === 'custom' && (
            <div className="grid grid-cols-[1fr_10rem] gap-4">
              <div className="space-y-2">
                <Label htmlFor="node-url">wRPC URL</Label>
                <Input
                  id="node-url"
                  placeholder="ws://192.168.1.10:17110"
                  value={url}
                  aria-invalid={url !== '' && !NODE_URL.test(url)}
                  onChange={(e) => setUrl(e.target.value.trim())}
                />
                <p className="text-xs text-muted-foreground">Borsh listens on 17110, JSON on 18110 by default.</p>
              </div>
              <div className="space-y-2">
                <Label id="node-encoding-label">Encoding</Label>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  aria-labelledby="node-encoding-label"
                  value={encoding}
                  onValueChange={(v) => v && setEncoding(v as 'borsh' | 'json')}
                >
                  <ToggleGroupItem value="borsh">Borsh</ToggleGroupItem>
                  <ToggleGroupItem value="json">JSON</ToggleGroupItem>
                </ToggleGroup>
              </div>
            </div>
          )}
        </CardContent>
        <CardFooter className="mt-4 justify-between gap-2">
          <div role="status" className="min-w-0 truncate text-sm">
            {node.status === 'connected' && (
              <span className="flex items-center gap-2">
                <ShieldCheck className="size-4 shrink-0 text-success" /> Connected to {node.url ?? 'the node'}
              </span>
            )}
            {node.status === 'connecting' && 'Connecting…'}
            {node.status === 'error' && <span className="text-destructive">{node.error}</span>}
            {node.status === 'disconnected' && <span className="text-warning">Disconnected, retrying</span>}
          </div>
          <div className="flex shrink-0 gap-2">
            <Button type="button" variant="outline" disabled={!valid || busy} onClick={() => void test()}>
              {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />}
              Test
            </Button>
            <Button type="submit" disabled={!valid}>
              Save
            </Button>
          </div>
        </CardFooter>
      </form>
    </Card>
  );
}

const OFFERS_NODE_URL = /^wss?:\/\/[^\s]+$/;

function DiscoveryCard() {
  const settings = useAtom(settingsState);
  const p2p = useDiscovery();
  const [mode, setMode] = useState(settings.discovery);
  const [url, setUrl] = useState(settings.offersNodeUrl);
  const valid = mode === 'satkas' || OFFERS_NODE_URL.test(url);
  const dirty = mode !== settings.discovery || (mode === 'offers-node' && url !== settings.offersNodeUrl);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    try {
      await updateSettings({ discovery: mode, offersNodeUrl: url });
      toast.success('Discovery saved; reconnecting');
    } catch (err) {
      toast.error('Could not save', { description: message(err) });
    }
  }

  const online = p2p.makers.filter((m) => m.online).length;
  return (
    <Card>
      <form onSubmit={(e) => void submit(e)} aria-label="Maker discovery">
        <CardHeader>
          <CardTitle>Maker discovery</CardTitle>
          <CardDescription>
            Where makers are found. satkas P2P reaches the makers&apos; nodes through Tor; a p2p-market-discovery node
            is a local daemon that follows which makers are online, and the app then asks each one for its prices
            through Tor every 30 seconds. Swaps always reach makers through Tor.
          </CardDescription>
        </CardHeader>
        <CardContent className="mt-4 space-y-4">
          <ToggleGroup
            type="single"
            variant="outline"
            aria-label="Discovery source"
            value={mode}
            onValueChange={(v) => v && setMode(v as Settings['discovery'])}
          >
            <ToggleGroupItem value="satkas">satkas P2P (Tor)</ToggleGroupItem>
            <ToggleGroupItem value="offers-node">p2p-market-discovery node</ToggleGroupItem>
          </ToggleGroup>
          {mode === 'offers-node' && (
            <div className="space-y-2">
              <Label htmlFor="offers-node-url">JSON-RPC URL</Label>
              <Input
                id="offers-node-url"
                placeholder="ws://127.0.0.1:9470"
                value={url}
                aria-invalid={!OFFERS_NODE_URL.test(url)}
                onChange={(e) => setUrl(e.target.value.trim())}
              />
              <p className="text-xs text-muted-foreground">
                The node needs JSON-RPC enabled, no cookie, and this app&apos;s origin in allowed_origins.
              </p>
            </div>
          )}
        </CardContent>
        <CardFooter className="mt-4 justify-between gap-2">
          <div role="status" className="min-w-0 truncate text-sm">
            {!dirty &&
              (p2p.error ? (
                <span className="text-destructive">{p2p.error}</span>
              ) : (
                `${online} maker${online === 1 ? '' : 's'} online`
              ))}
          </div>
          <Button type="submit" disabled={!valid || !dirty}>
            Save
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

function SeedsCard() {
  const settings = useAtom(settingsState);
  const [text, setText] = useState(settings.seeds.join('\n'));
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const invalid = lines.filter((l) => !ONION_P2P_ENDPOINT.test(l));
  const valid = lines.length > 0 && invalid.length === 0 && lines.length <= 20;

  async function save(seeds: string[]) {
    try {
      await updateSettings({ seeds });
      setText(seeds.join('\n'));
      toast.success('Seed nodes saved');
    } catch (err) {
      toast.error('Could not save', { description: message(err) });
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Seed nodes</CardTitle>
        <CardDescription>
          P2P nodes contacted when no known maker can be reached. One per line, as host.onion:port.
        </CardDescription>
      </CardHeader>
      <CardContent className="mt-4 space-y-2">
        <Label htmlFor="seeds" className="sr-only">
          Seed nodes
        </Label>
        <Textarea
          id="seeds"
          rows={4}
          className="font-mono text-xs"
          value={text}
          aria-invalid={!valid}
          onChange={(e) => setText(e.target.value)}
        />
        {invalid.length > 0 && <p className="text-xs text-destructive">Not an onion P2P address: {invalid[0]}</p>}
      </CardContent>
      <CardFooter className="mt-4 justify-end gap-2">
        <Button variant="outline" onClick={() => void save(DEFAULT_SEEDS)}>
          Reset to defaults
        </Button>
        <Button disabled={!valid} onClick={() => void save(lines)}>
          Save
        </Button>
      </CardFooter>
    </Card>
  );
}

type AdvancedKey = 'minDaaConfirmations' | 'kas2satMinInvoiceMinutes' | 'lnFeeCapMinSats' | 'lnFeeCapPercent';

const ADVANCED: { key: AdvancedKey; label: string; hint: string; min: number; max: number; step: number }[] = [
  {
    key: 'minDaaConfirmations',
    label: 'Confirmations before paying (DAA)',
    hint: 'LN → KAS: how deeply the maker’s KAS must be confirmed before the invoice is shown. About 10 per second.',
    min: 10,
    max: 10_000,
    step: 1,
  },
  {
    key: 'kas2satMinInvoiceMinutes',
    label: 'Minimum invoice time left (minutes)',
    hint: 'KAS → LN: your invoice must have at least this long left when the swap starts.',
    min: 5,
    max: 55,
    step: 1,
  },
  {
    key: 'lnFeeCapMinSats',
    label: 'Lightning fee cap (sats)',
    hint: 'Quotes whose Lightning fee is above both caps are refused.',
    min: 0,
    max: 100_000,
    step: 1,
  },
  {
    key: 'lnFeeCapPercent',
    label: 'Lightning fee cap (% of the amount)',
    hint: 'Applied together with the sat cap: the larger of the two is allowed.',
    min: 0,
    max: 20,
    step: 0.1,
  },
];

function AdvancedCard() {
  const settings = useAtom(settingsState);
  const [values, setValues] = useState<Record<AdvancedKey, string>>(() => ({
    minDaaConfirmations: String(settings.minDaaConfirmations),
    kas2satMinInvoiceMinutes: String(settings.kas2satMinInvoiceMinutes),
    lnFeeCapMinSats: String(settings.lnFeeCapMinSats),
    lnFeeCapPercent: String(settings.lnFeeCapPercent),
  }));
  const invalid = ADVANCED.filter(({ key, min, max, step }) => {
    const n = Number(values[key]);
    return !values[key] || !Number.isFinite(n) || n < min || n > max || (step === 1 && !Number.isInteger(n));
  }).map((a) => a.key);

  async function save(patch: Partial<Settings>) {
    try {
      await updateSettings(patch);
      toast.success('Saved', { description: 'New swaps use these values.' });
    } catch (err) {
      toast.error('Could not save', { description: message(err) });
    }
  }

  function reset() {
    const d = DEFAULT_SETTINGS;
    setValues({
      minDaaConfirmations: String(d.minDaaConfirmations),
      kas2satMinInvoiceMinutes: String(d.kas2satMinInvoiceMinutes),
      lnFeeCapMinSats: String(d.lnFeeCapMinSats),
      lnFeeCapPercent: String(d.lnFeeCapPercent),
    });
    void save({
      minDaaConfirmations: d.minDaaConfirmations,
      kas2satMinInvoiceMinutes: d.kas2satMinInvoiceMinutes,
      lnFeeCapMinSats: d.lnFeeCapMinSats,
      lnFeeCapPercent: d.lnFeeCapPercent,
    });
  }

  return (
    <Card>
      <form
        aria-label="Advanced"
        onSubmit={(e) => {
          e.preventDefault();
          if (invalid.length) return;
          void save(Object.fromEntries(ADVANCED.map(({ key }) => [key, Number(values[key])])));
        }}
      >
        <CardHeader>
          <CardTitle>Advanced</CardTitle>
          <CardDescription>
            Safety limits of the swaps. The defaults follow satkas; lower values are riskier.
          </CardDescription>
        </CardHeader>
        <CardContent className="mt-4 grid gap-4 sm:grid-cols-2">
          {ADVANCED.map(({ key, label, hint, min, max, step }) => (
            <div key={key} className="space-y-2">
              <Label htmlFor={key}>{label}</Label>
              <Input
                id={key}
                type="number"
                min={min}
                max={max}
                step={step}
                value={values[key]}
                aria-invalid={invalid.includes(key)}
                aria-describedby={`${key}-hint`}
                onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
              />
              <p
                id={`${key}-hint`}
                className={`text-xs ${invalid.includes(key) ? 'text-destructive' : 'text-muted-foreground'}`}
              >
                {invalid.includes(key) ? `Between ${min} and ${max}.` : hint}
              </p>
            </div>
          ))}
        </CardContent>
        <CardFooter className="mt-4 justify-end gap-2">
          <Button type="button" variant="outline" onClick={reset}>
            Reset to defaults
          </Button>
          <Button type="submit" disabled={invalid.length > 0}>
            Save
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

function ChangePasswordDialog() {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = current.length > 0 && next.length >= MIN_PASSWORD_LENGTH && next === repeat;

  function reset(o: boolean) {
    setOpen(o);
    if (!o) {
      setCurrent('');
      setNext('');
      setRepeat('');
      setError(null);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    setError(null);
    try {
      await changeVaultPassword(current, next);
      toast.success('Password changed');
      reset(false);
    } catch (err) {
      setError(err instanceof WrongPassword ? 'The current password is wrong.' : message(err));
    }
    setBusy(false);
  }

  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <KeyRound /> Change password
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={(e) => void submit(e)} className="space-y-4" aria-label="Change password">
          <DialogHeader>
            <DialogTitle>Change the vault password</DialogTitle>
            <DialogDescription>The vault is re-encrypted with the new password.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="current-password">Current password</Label>
            <PasswordInput id="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="next-password">New password</Label>
            <PasswordInput id="next-password" value={next} onChange={(e) => setNext(e.target.value)} />
            <p className="text-xs text-muted-foreground">At least {MIN_PASSWORD_LENGTH} characters.</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="repeat-next-password">Repeat new password</Label>
            <PasswordInput id="repeat-next-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="submit" disabled={!valid || busy}>
              {busy && <Loader2 className="animate-spin" />}
              Change password
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function VaultCard() {
  async function doExport() {
    try {
      const path = await exportVault();
      if (path) toast.success('Vault exported', { description: path });
    } catch (err) {
      toast.error('Export failed', { description: message(err) });
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Vault</CardTitle>
        <CardDescription>
          The export is the encrypted vault file: keep it safe, it opens only with your password.
        </CardDescription>
      </CardHeader>
      <CardFooter className="mt-4 gap-2">
        <ChangePasswordDialog />
        <Button variant="outline" onClick={() => void doExport()}>
          <Download /> Export vault
        </Button>
      </CardFooter>
    </Card>
  );
}

function AppearanceCard() {
  const settings = useAtom(settingsState);
  const { setTheme } = useTheme();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Appearance</CardTitle>
      </CardHeader>
      <CardContent className="mt-4">
        <ToggleGroup
          type="single"
          variant="outline"
          aria-label="Theme"
          value={settings.theme}
          onValueChange={(v) => {
            if (!v) return;
            const theme = v as Settings['theme'];
            setTheme(theme);
            void updateSettings({ theme });
          }}
        >
          <ToggleGroupItem value="system" aria-label="System theme">
            <Monitor /> System
          </ToggleGroupItem>
          <ToggleGroupItem value="light" aria-label="Light theme">
            <Sun /> Light
          </ToggleGroupItem>
          <ToggleGroupItem value="dark" aria-label="Dark theme">
            <Moon /> Dark
          </ToggleGroupItem>
        </ToggleGroup>
      </CardContent>
    </Card>
  );
}

export function SettingsPage() {
  const settings = useAtom(settingsState);
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <h1 className="text-2xl font-semibold">Settings</h1>
      <TorCard />
      <NodeCard />
      <DiscoveryCard />
      {settings.discovery === 'satkas' && <SeedsCard />}
      <AdvancedCard />
      <VaultCard />
      <AppearanceCard />
    </div>
  );
}
