import { DEFAULT_SETTINGS, parseSettings, type Settings } from '@/core/settings';
import { atom } from './atom';
import { bridge } from './bridge';
import { reconnectChain } from './chain-service';
import { discovery, restartDiscovery } from './discovery-service';
import { checkTor } from './tor-service';

export const settingsState = atom<Settings>(DEFAULT_SETTINGS);

export async function loadSettings(): Promise<Settings> {
  const { data, backup } = await bridge().store.read('settings');
  const settings = parseSettings(data ?? backup);
  settingsState.set(settings);
  await bridge().tor.configure(settings.tor);
  return settings;
}

/** Saves a change and applies it to the running services. */
export async function updateSettings(patch: Partial<Settings>): Promise<void> {
  const prev = settingsState.get();
  const next = parseSettings(JSON.stringify({ ...prev, ...patch }));
  await bridge().store.write('settings', JSON.stringify(next, null, 2));
  settingsState.set(next);
  if (next.tor.host !== prev.tor.host || next.tor.port !== prev.tor.port) {
    await bridge().tor.configure(next.tor);
    discovery()?.reconnect();
    void checkTor();
  }
  if (next.discovery !== prev.discovery || next.offersNodeUrl !== prev.offersNodeUrl) {
    void restartDiscovery(next).catch(() => undefined);
  } else if (next.seeds.join() !== prev.seeds.join()) discovery()?.setSeeds(next.seeds);
  if (JSON.stringify(next.node) !== JSON.stringify(prev.node)) void reconnectChain(next.node).catch(() => undefined);
}
