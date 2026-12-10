import { useSyncExternalStore } from 'react';
import { Directory } from '@/core/p2p/directory';
import { Discovery, type DiscoverySnapshot } from '@/core/p2p/discovery';
import { bridge } from './bridge';

let instance: Discovery | null = null;

export async function startDiscovery(seeds: string[]): Promise<Discovery> {
  if (instance) return instance;
  const taker = bridge();
  const stored = await taker.store.read('peers').catch(() => ({ data: null, backup: null }));
  const directory = Directory.parse(stored.data ?? stored.backup);
  instance = new Discovery({
    transport: taker.p2p,
    seeds,
    directory,
    persist: (text) => void taker.store.write('peers', text).catch(() => undefined),
  });
  instance.start();
  return instance;
}

export function discovery(): Discovery | null {
  return instance;
}

const IDLE: DiscoverySnapshot = { running: false, makers: [], connected: 0, connecting: 0, clockSkewSuspected: false };
const noop = () => () => undefined;

export function useDiscovery(): DiscoverySnapshot {
  return useSyncExternalStore(instance?.subscribe ?? noop, instance?.getSnapshot ?? (() => IDLE));
}
