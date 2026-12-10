import type { ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import { toast } from 'sonner';
import { bridge } from '@/services/bridge';

/** Opens the Kaspa explorer in the system browser (the only external site the app opens). */
export function ExplorerLink({ kind, id, children }: { kind: 'tx' | 'address'; id: string; children?: ReactNode }) {
  const url = `https://explorer.kaspa.org/${kind === 'tx' ? 'txs' : 'addresses'}/${id}`;
  return (
    <a
      href={url}
      className="inline-flex items-center gap-1 text-link underline-offset-4 hover:underline"
      onClick={(e) => {
        e.preventDefault();
        bridge()
          .shell.openExplorer(url)
          .catch((err: unknown) => toast.error('Could not open the explorer', { description: String(err) }));
      }}
    >
      {children ?? 'View in explorer'}
      <ExternalLink className="size-3.5" aria-hidden />
      <span className="sr-only">(opens in your browser)</span>
    </a>
  );
}
