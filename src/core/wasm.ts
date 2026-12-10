// Loads the Kaspa WASM SDK once. Every module that uses the SDK imports it from here, after `loadKaspa()` resolved.
import init, { initSync } from '@/wasm/kaspa/kaspa.js';

export * as kaspa from '@/wasm/kaspa/kaspa.js';

let loading: Promise<void> | null = null;
let loaded = false;

/** Browser / Electron renderer: fetches the .wasm file from `url`. */
export function loadKaspa(url: string | URL): Promise<void> {
  loading ??= init({ module_or_path: url }).then(() => {
    loaded = true;
  });
  return loading;
}

/** Node (tests): instantiates from bytes already read. */
export function loadKaspaSync(bytes: BufferSource): void {
  if (loaded) return;
  initSync({ module: bytes });
  loaded = true;
}

export function isKaspaLoaded(): boolean {
  return loaded;
}
