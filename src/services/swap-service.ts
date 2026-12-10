import { useSyncExternalStore } from 'react';
import { MakerClient } from '@/core/protocol/maker-client';
import { SwapEngine, type EngineSnapshot, type RecordStore } from '@/core/swap/engine';
import { isSwapRecord } from '@/core/swap/record';
import { atom, useAtom } from './atom';
import { bridge } from './bridge';
import { chain } from './chain-service';
import { settingsState } from './settings-service';
import { currentVault } from './vault-service';

/** Set once the vault is unlocked and the saved swaps are resumed. */
export const engineState = atom<SwapEngine | null>(null);
/** Why the engine could not start (e.g. an unreadable vault), shown instead of the swaps. */
export const engineError = atom<string | null>(null);
let starting: Promise<SwapEngine> | null = null;

/** Swap records live in the encrypted vault; every change is written before the engine acts on it. */
const vaultStore: RecordStore = {
  load: () => currentVault().data.swaps.filter(isSwapRecord),
  save: (records) => currentVault().update((data) => ({ ...data, swaps: records })),
};

/** Starts the engine once the vault is open and resumes the swaps it holds. */
export function startSwapEngine(): Promise<SwapEngine> {
  starting ??= (async () => {
    const engine = new SwapEngine({
      chain: chain(),
      store: vaultStore,
      makerClient: (maker) => new MakerClient(bridge().maker, maker.swapEndpoint, maker.pubkey),
      settings: () => {
        const s = settingsState.get();
        return {
          minDaaConfirmations: s.minDaaConfirmations,
          kas2satMinInvoiceRemainingS: s.kas2satMinInvoiceMinutes * 60,
          lnFeeCap: { minSats: s.lnFeeCapMinSats, ratio: s.lnFeeCapPercent / 100 },
        };
      },
    });
    await engine.resume();
    engineState.set(engine);
    return engine;
  })();
  starting.catch((e: unknown) => {
    starting = null;
    engineError.set(e instanceof Error ? e.message : String(e));
  });
  return starting;
}

export function swapEngine(): SwapEngine {
  const engine = engineState.get();
  if (!engine) throw new Error('The swap engine starts when the vault is unlocked');
  return engine;
}

const EMPTY: EngineSnapshot = { records: [], events: {} };
const noop = () => () => undefined;

export function useSwaps(): EngineSnapshot {
  const engine = useAtom(engineState);
  return useSyncExternalStore(engine?.subscribe ?? noop, engine?.getSnapshot ?? (() => EMPTY));
}
