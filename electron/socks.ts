// Minimal SOCKS5 client (RFC 1928, no authentication). The destination is sent as a domain name, so Tor resolves
// the onion address itself.
import net from 'node:net';
import type { TorConfig } from './ipc-contract.js';

const REPLY_ERRORS: Record<number, string> = {
  1: 'general SOCKS server failure',
  2: 'connection not allowed by ruleset',
  3: 'network unreachable',
  4: 'host unreachable (the onion service may be offline)',
  5: 'connection refused',
  6: 'TTL expired',
  7: 'command not supported',
  8: 'address type not supported',
};

class Reader {
  private buffer = Buffer.alloc(0);
  private waiting: { size: number; resolve: (b: Buffer) => void; reject: (e: Error) => void } | null = null;
  private failure: Error | null = null;

  constructor(private readonly socket: net.Socket) {
    socket.on('data', this.onData);
    socket.once('error', (error) => this.fail(error));
    socket.once('close', () => this.fail(new Error('The SOCKS proxy closed the connection')));
  }

  private onData = (chunk: Buffer) => {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    this.flush();
  };

  private flush() {
    if (this.waiting && this.buffer.length >= this.waiting.size) {
      const { size, resolve } = this.waiting;
      this.waiting = null;
      const out = this.buffer.subarray(0, size);
      this.buffer = this.buffer.subarray(size);
      resolve(out);
    }
  }

  private fail(error: Error) {
    this.failure ??= error;
    if (this.waiting) {
      const { reject } = this.waiting;
      this.waiting = null;
      reject(error);
    }
  }

  read(size: number): Promise<Buffer> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.waiting = { size, resolve, reject };
      this.flush();
    });
  }

  /** Stops listening and returns any bytes that arrived after the handshake. */
  detach(): Buffer {
    this.socket.off('data', this.onData);
    return this.buffer;
  }
}

function connectTcp(config: TorConfig, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: config.host, port: config.port });
    socket.setTimeout(timeoutMs, () => socket.destroy(new Error('Timed out reaching the Tor SOCKS proxy')));
    socket.once('connect', () => resolve(socket));
    socket.once('error', (error) => reject(new Error(`Tor SOCKS proxy not reachable: ${error.message}`)));
  });
}

async function greet(socket: net.Socket, reader: Reader) {
  socket.write(Buffer.from([0x05, 0x01, 0x00]));
  const reply = await reader.read(2);
  if (reply[0] !== 0x05 || reply[1] !== 0x00) throw new Error('The proxy is not a SOCKS5 proxy without authentication');
}

/** Checks that a SOCKS5 proxy answers at `config`. */
export async function checkSocks(config: TorConfig, timeoutMs = 5_000): Promise<void> {
  const socket = await connectTcp(config, timeoutMs);
  try {
    await greet(socket, new Reader(socket));
  } finally {
    socket.destroy();
  }
}

/**
 * Opens a TCP stream to `host:port` through the proxy. Resolves once the proxy reports the stream as connected.
 * Any bytes the remote sent early are returned so the caller can feed them to its own parser.
 */
export async function socksConnect(
  config: TorConfig,
  host: string,
  port: number,
  timeoutMs = 90_000,
): Promise<{ socket: net.Socket; early: Buffer }> {
  const socket = await connectTcp(config, timeoutMs);
  const reader = new Reader(socket);
  try {
    await greet(socket, reader);
    const name = Buffer.from(host, 'ascii');
    if (name.length > 255) throw new Error('Host name too long');
    socket.write(
      Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, name.length]), name, Buffer.from([port >> 8, port & 0xff])]),
    );
    const [version, reply = 0xff, , type] = await reader.read(4);
    if (version !== 0x05) throw new Error('Malformed SOCKS reply');
    if (reply !== 0x00) throw new Error(`Tor could not connect: ${REPLY_ERRORS[reply] ?? `error ${reply}`}`);
    // Skip the bound address, whose size depends on its type.
    const size = type === 0x01 ? 4 : type === 0x04 ? 16 : ((await reader.read(1))[0] ?? 0);
    await reader.read(size + 2);
    socket.setTimeout(0);
    return { socket, early: reader.detach() };
  } catch (error) {
    socket.destroy();
    throw error;
  }
}
