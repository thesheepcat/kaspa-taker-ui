// Types shared by the main process, the preload script and the renderer. Types only: nothing here runs.

export interface TorConfig {
  host: string;
  port: number;
}

export interface TorStatus {
  reachable: boolean;
  error?: string;
}

export interface HttpResult {
  status: number;
  text: string;
}

/** Files the renderer may read and write. Anything else is refused by the main process. */
export type StoreName = 'settings' | 'peers' | 'vault';

export interface StoreReadResult {
  /** The current generation, or null when the file does not exist. */
  data: string | null;
  /** The previous generation, kept by every write, or null. */
  backup: string | null;
}

export type P2PEvent =
  | { id: number; kind: 'open' }
  | { id: number; kind: 'line'; line: string }
  | { id: number; kind: 'closed'; error?: string };

/** What the preload script exposes as `window.taker`. */
export interface TakerBridge {
  tor: {
    configure(config: TorConfig): Promise<void>;
    check(): Promise<TorStatus>;
  };
  maker: {
    /** POST `body` to `http://<onion>/` through Tor. */
    post(endpoint: string, body: string): Promise<HttpResult>;
  };
  p2p: {
    /** Opens a TCP stream to `<onion>:<port>` through Tor and returns its id; events follow on `onEvent`. */
    open(endpoint: string): Promise<number>;
    send(id: number, line: string): Promise<void>;
    close(id: number): Promise<void>;
    onEvent(listener: (event: P2PEvent) => void): () => void;
  };
  store: {
    read(name: StoreName): Promise<StoreReadResult>;
    write(name: StoreName, data: string): Promise<void>;
    /** Lets the user save a copy of a stored file. Resolves to the chosen path, or null when cancelled. */
    exportFile(name: StoreName, suggestedName: string): Promise<string | null>;
  };
  shell: {
    openExplorer(url: string): Promise<void>;
  };
}

export const IPC = {
  torConfigure: 'tor:configure',
  torCheck: 'tor:check',
  makerPost: 'maker:post',
  p2pOpen: 'p2p:open',
  p2pSend: 'p2p:send',
  p2pClose: 'p2p:close',
  p2pEvent: 'p2p:event',
  storeRead: 'store:read',
  storeWrite: 'store:write',
  storeExport: 'store:export',
  openExplorer: 'shell:open-explorer',
} as const;

export const ONION_HOST = /^[a-z2-7]{56}\.onion$/;
export const ONION_ENDPOINT = /^([a-z2-7]{56}\.onion):(\d{1,5})$/;
export const EXPLORER_URL = /^https:\/\/explorer\.kaspa\.org\/(addresses|txs)\/[a-z0-9:]+$/;
