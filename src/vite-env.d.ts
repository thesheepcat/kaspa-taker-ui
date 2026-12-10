/// <reference types="vite/client" />
import type { TakerBridge } from '@electron/ipc-contract';

declare global {
  const __APP_VERSION__: string;
  interface Window {
    taker: TakerBridge;
  }
}
