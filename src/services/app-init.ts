import { startChain } from './chain-service';
import { startDiscovery } from './discovery-service';
import { loadSettings } from './settings-service';
import { startTorMonitor } from './tor-service';
import { startSwapEngine } from './swap-service';
import { loadVaultStatus, vaultState } from './vault-service';

let started: Promise<void> | null = null;

/**
 * Boot sequence: settings (Tor proxy) → Tor monitor → P2P discovery → Kaspa node (background) → vault status.
 * The swap engine starts when the vault is unlocked.
 */
export function initApp(): Promise<void> {
  started ??= (async () => {
    const settings = await loadSettings();
    startTorMonitor();
    await startDiscovery(settings.seeds);
    startChain(settings.node);
    vaultState.subscribe(() => {
      if (vaultState.get().phase === 'unlocked') {
        // A failure is published on `engineError`.
        startSwapEngine().catch(() => undefined);
      }
    });
    await loadVaultStatus();
  })();
  return started;
}
