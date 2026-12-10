import { ShieldAlert } from 'lucide-react';
import { Link } from 'react-router';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { useAtom } from '@/services/atom';
import { settingsState } from '@/services/settings-service';
import { torState } from '@/services/tor-service';

/** Makers are only ever contacted through Tor (decision O6). */
export function TorAlert() {
  const tor = useAtom(torState);
  const { tor: cfg } = useAtom(settingsState);
  if (tor.status !== 'unreachable') return null;
  return (
    <Alert variant="destructive">
      <ShieldAlert />
      <AlertTitle>Tor is not reachable at {`${cfg.host}:${cfg.port}`}</AlertTitle>
      <AlertDescription>
        <p>
          Makers are contacted only through Tor. Start Tor (the tor service, or Tor Browser, which listens on port 9150)
          and check the address in{' '}
          <Link to="/settings" className="underline">
            Settings
          </Link>
          .
        </p>
        {tor.error && <p className="text-xs opacity-80">{tor.error}</p>}
      </AlertDescription>
    </Alert>
  );
}
