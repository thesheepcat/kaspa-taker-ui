import { useSyncExternalStore } from 'react';
import { Directory } from '@/core/p2p/directory';
import { Discovery, type DiscoverySnapshot } from '@/core/p2p/discovery';
import { OffersNodeDiscovery } from '@/core/p2p/offers-node';
import { tiersFromPriceReply } from '@/core/p2p/offers';
import { MakerClient } from '@/core/protocol/maker-client';
import { kaspa } from '@/core/wasm';
import type { Settings } from '@/core/settings';
import { bridge } from './bridge';

/** The maker source chosen in Settings: satkas P2P over Tor, or a local p2p-market-discovery node. */
type Source = Discovery | OffersNodeDiscovery;

let instance: Source | null = null;
let unwatch: (() => void) | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

let priceKey: string | null = null;
function sessionKey(): string {
  if (!priceKey) {
    const kp = kaspa.Keypair.random();
    try {
      priceKey = kp.privateKey;
    } finally {
      kp.free();
    }
  }
  return priceKey;
}

async function create(settings: Settings): Promise<Source> {
  if (settings.discovery === 'offers-node') {
    // Price requests are signed with a throwaway key of this session, never a swap's: the maker reserves its offers
    // per key for a short while on every request.
    const key = sessionKey();
    return new OffersNodeDiscovery({
      url: settings.offersNodeUrl,
      fetchPrices: async (pubkey, endpoint, swapType) =>
        tiersFromPriceReply(await new MakerClient(bridge().maker, endpoint, pubkey).price(swapType, key)),
    });
  }
  const taker = bridge();
  const stored = await taker.store.read('peers').catch(() => ({ data: null, backup: null }));
  return new Discovery({
    transport: taker.p2p,
    seeds: settings.seeds,
    directory: Directory.parse(stored.data ?? stored.backup),
    persist: (text) => void taker.store.write('peers', text).catch(() => undefined),
  });
}

async function install(settings: Settings): Promise<Source> {
  const next = await create(settings);
  unwatch?.();
  instance?.stop();
  instance = next;
  unwatch = next.subscribe(notify);
  next.start();
  notify();
  return next;
}

export async function startDiscovery(settings: Settings): Promise<Source> {
  return instance ?? install(settings);
}

/** Switches the maker source after a change of the discovery settings. */
export function restartDiscovery(settings: Settings): Promise<Source> {
  return install(settings);
}

/** The satkas P2P discovery, when it is the active source. */
export function discovery(): Discovery | null {
  return instance instanceof Discovery ? instance : null;
}

const IDLE: DiscoverySnapshot = { running: false, makers: [], connected: 0, connecting: 0, clockSkewSuspected: false };
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useDiscovery(): DiscoverySnapshot {
  return useSyncExternalStore(subscribe, () => instance?.getSnapshot() ?? IDLE);
}
