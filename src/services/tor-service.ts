import { atom } from './atom';
import { bridge } from './bridge';

export interface TorState {
  status: 'unknown' | 'checking' | 'reachable' | 'unreachable';
  error?: string;
  checkedAt?: number;
}

export const torState = atom<TorState>({ status: 'unknown' });

const POLL_MS = 30_000;
let timer: ReturnType<typeof setInterval> | null = null;

/** Probes the configured SOCKS proxy (a SOCKS5 greeting; Tor itself is used only by maker and P2P traffic). */
export async function checkTor(): Promise<TorState> {
  torState.set((s) => ({ ...s, status: s.status === 'unknown' ? 'checking' : s.status }));
  const result = await bridge()
    .tor.check()
    .catch((e: unknown) => ({ reachable: false, error: String(e) }));
  const next: TorState = result.reachable
    ? { status: 'reachable', checkedAt: Date.now() }
    : { status: 'unreachable', error: result.error, checkedAt: Date.now() };
  torState.set(next);
  return next;
}

export function startTorMonitor(): void {
  if (timer) return;
  void checkTor();
  timer = setInterval(() => void checkTor(), POLL_MS);
}
