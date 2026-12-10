import type { TakerBridge } from '@electron/ipc-contract';

/** The Electron preload API. The renderer only runs inside the app window. */
export function bridge(): TakerBridge {
  if (!('taker' in window)) throw new Error('KaspaSwap Taker must run inside its desktop app');
  return window.taker;
}
