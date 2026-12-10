// The app's own Tor plumbing (electron/socks.ts, electron/p2p-pipe.ts) driven from Node, for live tests.
import type { WebContents } from 'electron';
import type { P2PEvent, TorConfig } from '@electron/ipc-contract';
import { P2PPipe } from '@electron/p2p-pipe';
import { socksConnect } from '@electron/socks';
import type { P2PTransport } from '@/core/p2p/discovery';
import type { MakerTransport } from '@/core/protocol/maker-client';

export const TOR: TorConfig = {
  host: process.env.E2E_TOR_HOST ?? '127.0.0.1',
  port: Number(process.env.E2E_TOR_PORT ?? 9050),
};

export function p2pTransport(): P2PTransport & { closeAll(): void } {
  const listeners = new Set<(event: P2PEvent) => void>();
  const owner = {
    isDestroyed: () => false,
    send: (_channel: string, event: P2PEvent) => listeners.forEach((l) => l(event)),
  } as unknown as WebContents;
  const pipe = new P2PPipe(() => TOR);
  return {
    open: (endpoint) => Promise.resolve(pipe.open(owner, endpoint)),
    send: (id, line) => Promise.resolve(pipe.send(id, line)),
    close: (id) => Promise.resolve(pipe.close(id)),
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    closeAll: () => pipe.closeOwnedBy(owner),
  };
}

/** HTTP/1.1 POST to `http://<onion>/` over Tor, as the main process does with its Tor session. */
export const makerTransport: MakerTransport = {
  async post(endpoint, body) {
    const { socket, early } = await socksConnect(TOR, endpoint, 80);
    const chunks: Buffer[] = early.length ? [early] : [];
    const done = new Promise<void>((resolve, reject) => {
      socket.on('data', (c: Buffer) => chunks.push(c));
      socket.once('end', resolve);
      socket.once('error', reject);
      socket.setTimeout(90_000, () => reject(new Error('Maker timeout')));
    });
    const payload = Buffer.from(body, 'utf8');
    socket.write(
      `POST / HTTP/1.1\r\nHost: ${endpoint}\r\nContent-Type: application/json\r\nAccept: application/json\r\n` +
        `Content-Length: ${payload.length}\r\nConnection: close\r\n\r\n`,
    );
    socket.write(payload);
    try {
      await done;
    } finally {
      socket.destroy();
    }
    const raw = Buffer.concat(chunks);
    const split = raw.indexOf('\r\n\r\n');
    const head = raw.subarray(0, split).toString('latin1');
    let content: Buffer = raw.subarray(split + 4);
    if (/^transfer-encoding:\s*chunked/im.test(head)) content = dechunk(content);
    const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(head)?.[1] ?? 0);
    return { status, text: content.toString('utf8') };
  },
};

function dechunk(data: Buffer): Buffer {
  const out: Buffer[] = [];
  let i = 0;
  for (;;) {
    const eol = data.indexOf('\r\n', i);
    const size = parseInt(data.subarray(i, eol).toString('latin1'), 16);
    if (!size) return Buffer.concat(out);
    out.push(data.subarray(eol + 2, eol + 2 + size));
    i = eol + 2 + size + 2;
  }
}
