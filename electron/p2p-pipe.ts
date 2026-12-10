// TCP streams to satkas P2P nodes through Tor. This is a pipe: it splits the stream into lines and hands them to the
// renderer, which parses and verifies them. Framing rules follow satkas `NodeConnection.data_received`.
import type net from 'node:net';
import type { WebContents } from 'electron';
import { IPC, ONION_ENDPOINT, type P2PEvent, type TorConfig } from './ipc-contract.js';
import { socksConnect } from './socks.js';

const MAX_LINE = 256 * 1024;
const STALE_PARTIAL_MS = 30_000;
const MAX_STREAMS = 16;

interface Stream {
  socket: net.Socket | null;
  owner: WebContents;
  partial: string;
  partialSince: number;
  closed: boolean;
}

export class P2PPipe {
  private nextId = 1;
  private readonly streams = new Map<number, Stream>();

  constructor(private readonly tor: () => TorConfig) {}

  open(owner: WebContents, endpoint: string): number {
    const match = ONION_ENDPOINT.exec(endpoint);
    if (!match) throw new Error(`Not an onion endpoint: ${endpoint}`);
    const [, host = '', portText] = match;
    const port = Number(portText);
    if (port < 1 || port > 65535) throw new Error(`Invalid port: ${endpoint}`);
    if (this.streams.size >= MAX_STREAMS) throw new Error('Too many P2P connections');

    const id = this.nextId++;
    const stream: Stream = { socket: null, owner, partial: '', partialSince: 0, closed: false };
    this.streams.set(id, stream);
    socksConnect(this.tor(), host, port).then(
      ({ socket, early }) => {
        if (stream.closed) {
          socket.destroy();
          return;
        }
        stream.socket = socket;
        socket.setEncoding('utf8');
        socket.on('data', (chunk: string) => this.onData(id, chunk));
        socket.once('error', (error) => this.finish(id, error.message));
        socket.once('close', () => this.finish(id));
        this.emit(stream, { id, kind: 'open' });
        if (early.length) this.onData(id, early.toString('utf8'));
      },
      (error: Error) => this.finish(id, error.message),
    );
    return id;
  }

  send(id: number, line: string) {
    const stream = this.streams.get(id);
    if (!stream?.socket) throw new Error('The P2P connection is not open');
    if (line.includes('\n') || line.length > MAX_LINE) throw new Error('Invalid P2P message');
    stream.socket.write(line + '\n');
  }

  close(id: number) {
    const stream = this.streams.get(id);
    if (!stream) return;
    stream.socket?.destroy();
    this.finish(id);
  }

  /** Closes every stream a window opened, e.g. when it reloads. */
  closeOwnedBy(owner: WebContents) {
    for (const [id, stream] of this.streams) if (stream.owner === owner) this.close(id);
  }

  private onData(id: number, chunk: string) {
    const stream = this.streams.get(id);
    if (!stream) return;
    const now = Date.now();
    if (stream.partial && now - stream.partialSince > STALE_PARTIAL_MS) stream.partial = '';
    const parts = (stream.partial + chunk).split('\n');
    const rest = parts.pop() ?? '';
    for (const line of parts) {
      const trimmed = line.trim();
      if (trimmed) this.emit(stream, { id, kind: 'line', line: trimmed });
    }
    if (rest.length > MAX_LINE) {
      this.close(id);
      return;
    }
    if (rest && !stream.partial) stream.partialSince = now;
    stream.partial = rest;
  }

  private finish(id: number, error?: string) {
    const stream = this.streams.get(id);
    if (!stream || stream.closed) return;
    stream.closed = true;
    this.streams.delete(id);
    this.emit(stream, error ? { id, kind: 'closed', error } : { id, kind: 'closed' });
  }

  private emit(stream: Stream, event: P2PEvent) {
    if (!stream.owner.isDestroyed()) stream.owner.send(IPC.p2pEvent, event);
  }
}
