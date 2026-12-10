// Sandboxed preload: CommonJS, and nothing but `electron` may be required here.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- the only import form a sandboxed CommonJS preload allows
import electron = require('electron');
import type { P2PEvent, StoreName, TakerBridge, TorConfig } from './ipc-contract.js';

// Mirrors IPC in ipc-contract.ts (a sandboxed preload cannot import it at run time).
const IPC = {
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

const { contextBridge, ipcRenderer } = electron;
type IpcRendererEvent = electron.IpcRendererEvent;

const bridge: TakerBridge = {
  tor: {
    configure: (config: TorConfig) => ipcRenderer.invoke(IPC.torConfigure, config),
    check: () => ipcRenderer.invoke(IPC.torCheck),
  },
  maker: {
    post: (endpoint: string, body: string) => ipcRenderer.invoke(IPC.makerPost, endpoint, body),
  },
  p2p: {
    open: (endpoint: string) => ipcRenderer.invoke(IPC.p2pOpen, endpoint),
    send: (id: number, line: string) => ipcRenderer.invoke(IPC.p2pSend, id, line),
    close: (id: number) => ipcRenderer.invoke(IPC.p2pClose, id),
    onEvent: (listener: (event: P2PEvent) => void) => {
      const wrapped = (_event: IpcRendererEvent, payload: P2PEvent) => listener(payload);
      ipcRenderer.on(IPC.p2pEvent, wrapped);
      return () => {
        ipcRenderer.off(IPC.p2pEvent, wrapped);
      };
    },
  },
  store: {
    read: (name: StoreName) => ipcRenderer.invoke(IPC.storeRead, name),
    write: (name: StoreName, data: string) => ipcRenderer.invoke(IPC.storeWrite, name, data),
    exportFile: (name: StoreName, suggestedName: string) => ipcRenderer.invoke(IPC.storeExport, name, suggestedName),
  },
  shell: {
    openExplorer: (url: string) => ipcRenderer.invoke(IPC.openExplorer, url),
  },
};

contextBridge.exposeInMainWorld('taker', bridge);
