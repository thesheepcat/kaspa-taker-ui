import { Lock, LockOpen, Radio, Server, ShieldAlert, ShieldCheck, Loader2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { useAtom } from '@/services/atom';
import { torState } from '@/services/tor-service';
import { useDiscovery } from '@/services/discovery-service';
import { useNodeState } from '@/services/chain-service';
import { vaultState } from '@/services/vault-service';
import { cn } from '@/lib/utils';

function Item({ icon, label, tone }: { icon: ReactNode; label: string; tone: 'ok' | 'warn' | 'muted' }) {
  return (
    <div
      className={cn(
        'flex items-center gap-1.5 text-xs [&_svg]:size-3.5',
        tone === 'ok' && 'text-success',
        tone === 'warn' && 'text-warning',
        tone === 'muted' && 'text-muted-foreground',
      )}
    >
      {icon}
      <span>{label}</span>
    </div>
  );
}

export function StatusBar() {
  const tor = useAtom(torState);
  const p2p = useDiscovery();
  const vault = useAtom(vaultState);
  const node = useNodeState();
  const online = p2p.makers.filter((m) => m.online).length;
  return (
    <footer
      aria-label="Status"
      className="flex h-8 shrink-0 items-center gap-5 border-t bg-sidebar px-4 text-sidebar-foreground"
    >
      {tor.status === 'reachable' ? (
        <Item icon={<ShieldCheck />} label="Tor reachable" tone="ok" />
      ) : tor.status === 'unreachable' ? (
        <Item icon={<ShieldAlert />} label="Tor not reachable" tone="warn" />
      ) : (
        <Item icon={<Loader2 className="animate-spin" />} label="Checking Tor" tone="muted" />
      )}
      <Item
        icon={<Radio />}
        label={`${online} maker${online === 1 ? '' : 's'} online${p2p.connecting ? ' · connecting' : ''}`}
        tone={online > 0 ? 'ok' : 'muted'}
      />
      {node.status === 'connected' ? (
        <Item
          icon={<Server />}
          label={`Kaspa node connected${node.virtualDaaScore ? ` · DAA ${node.virtualDaaScore.toLocaleString()}` : ''}`}
          tone="ok"
        />
      ) : node.status === 'connecting' ? (
        <Item icon={<Loader2 className="animate-spin" />} label="Connecting to the Kaspa node" tone="muted" />
      ) : node.status === 'error' ? (
        <Item icon={<Server />} label={`Kaspa node: ${node.error ?? 'error'}`} tone="warn" />
      ) : (
        <Item icon={<Server />} label="Kaspa node not connected" tone={node.status === 'idle' ? 'muted' : 'warn'} />
      )}
      <div className="ml-auto">
        {vault.phase === 'unlocked' ? (
          <Item icon={<LockOpen />} label="Vault unlocked" tone="ok" />
        ) : (
          <Item icon={<Lock />} label="Vault locked" tone="muted" />
        )}
      </div>
    </footer>
  );
}
