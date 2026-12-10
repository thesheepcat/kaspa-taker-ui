/**
 * ChainClient over the WASM RpcClient (spec §5.5): public Resolver (default) or a custom wRPC URL. One persistent
 * connection shared by all swaps; the SDK reconnects on its own.
 */
import { kaspa } from '@/core/wasm';
import { NETWORK } from '@/core/swap/constants';
import { NodeUnavailable } from '@/core/swap/errors';
import type { ChainClient, ChainInfo, ChainUtxo } from './chain-client';

export type NodeConfig = { kind: 'resolver' } | { kind: 'custom'; url: string; encoding: 'borsh' | 'json' };

export interface NodeState {
  status: 'idle' | 'connecting' | 'connected' | 'disconnected' | 'error';
  url?: string;
  serverVersion?: string;
  virtualDaaScore?: bigint;
  error?: string;
}

const CONNECT_TIMEOUT_MS = 30_000;
const PROBE_TIMEOUT_MS = 15_000;
const FALLBACK_FEERATE = 100;

export class RpcChainClient implements ChainClient {
  private rpc: kaspa.RpcClient | null = null;
  private state: NodeState = { status: 'idle' };
  private readonly listeners = new Set<() => void>();
  private connecting: Promise<void> | null = null;

  /** `probe`: one attempt that fails fast (Settings "Test"); otherwise the SDK keeps retrying until it connects. */
  constructor(
    private config: NodeConfig,
    private readonly options: { probe?: boolean } = {},
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = (): NodeState => this.state;

  private set(next: NodeState) {
    this.state = next;
    for (const l of this.listeners) l();
  }

  /** Connects (or reconnects with a new configuration) and checks the node is a synced mainnet node with UTXO index. */
  async connect(config: NodeConfig = this.config): Promise<void> {
    if (this.connecting && config === this.config) return this.connecting;
    this.config = config;
    this.connecting = this.doConnect().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async doConnect(): Promise<void> {
    await this.disconnect();
    this.set({ status: 'connecting' });
    const rpc =
      this.config.kind === 'resolver'
        ? new kaspa.RpcClient({ resolver: new kaspa.Resolver(), networkId: NETWORK })
        : new kaspa.RpcClient({
            url: this.config.url,
            encoding: this.config.encoding === 'borsh' ? kaspa.Encoding.Borsh : kaspa.Encoding.SerdeJson,
            networkId: NETWORK,
          });
    rpc.addEventListener('connect', () => void this.refresh());
    rpc.addEventListener('disconnect', () => {
      if (this.rpc === rpc) this.set({ ...this.state, status: 'disconnected' });
    });
    this.rpc = rpc;
    try {
      await rpc.connect({
        timeoutDuration: this.options.probe ? PROBE_TIMEOUT_MS : CONNECT_TIMEOUT_MS,
        strategy: this.options.probe ? 'fallback' : 'retry',
      });
      await this.refresh();
    } catch (e) {
      this.set({ status: 'error', error: e instanceof Error ? e.message : String(e) });
      throw new NodeUnavailable(this.state.error ?? 'Cannot connect to the Kaspa node');
    }
  }

  private async refresh(): Promise<void> {
    const rpc = this.rpc;
    if (!rpc) return;
    try {
      const info = await this.info();
      if (info.networkId !== NETWORK) throw new Error(`The node is on ${info.networkId}, not mainnet`);
      if (!info.hasUtxoIndex) throw new Error('The node has no UTXO index (start it with --utxoindex)');
      if (!info.isSynced) throw new Error('The node is not synced yet');
      this.set({
        status: 'connected',
        url: rpc.url ?? undefined,
        serverVersion: info.serverVersion,
        virtualDaaScore: info.virtualDaaScore,
      });
    } catch (e) {
      this.set({ status: 'error', url: rpc.url ?? undefined, error: e instanceof Error ? e.message : String(e) });
    }
  }

  async disconnect(): Promise<void> {
    const rpc = this.rpc;
    this.rpc = null;
    if (!rpc) return;
    rpc.removeAllEventListeners();
    await rpc.disconnect().catch(() => undefined);
    rpc.free();
  }

  private client(): kaspa.RpcClient {
    if (!this.rpc?.isConnected) throw new NodeUnavailable('Not connected to a Kaspa node');
    return this.rpc;
  }

  private async call<T>(fn: (rpc: kaspa.RpcClient) => Promise<T>): Promise<T> {
    const rpc = this.client();
    try {
      return await fn(rpc);
    } catch (e) {
      throw new NodeUnavailable(e instanceof Error ? e.message : String(e), { cause: e });
    }
  }

  async info(): Promise<ChainInfo> {
    const r = await this.call((rpc) => rpc.getServerInfo());
    return {
      networkId: r.networkId,
      serverVersion: r.serverVersion,
      hasUtxoIndex: r.hasUtxoIndex,
      isSynced: r.isSynced,
      virtualDaaScore: r.virtualDaaScore,
    };
  }

  async virtualDaaScore(): Promise<bigint> {
    const r = await this.call((rpc) => rpc.getBlockDagInfo());
    if (this.state.status === 'connected') this.set({ ...this.state, virtualDaaScore: r.virtualDaaScore });
    return r.virtualDaaScore;
  }

  async utxos(addresses: string[]): Promise<Map<string, ChainUtxo[]>> {
    const out = new Map<string, ChainUtxo[]>(addresses.map((a) => [a, []]));
    if (addresses.length === 0) return out;
    const r = await this.call((rpc) => rpc.getUtxosByAddresses(addresses));
    for (const e of r.entries) {
      const address = e.address?.toString();
      const list = address ? out.get(address) : undefined;
      if (list) {
        list.push({
          transactionId: e.outpoint.transactionId,
          index: e.outpoint.index,
          amount: e.amount,
          blockDaaScore: e.blockDaaScore,
          script: e.scriptPublicKey.script,
        });
      }
      e.free();
    }
    return out;
  }

  async feerate(): Promise<number> {
    try {
      const r = await this.call((rpc) => rpc.getFeeEstimate());
      const f = r.estimate.priorityBucket.feerate;
      return Number.isFinite(f) && f > 0 ? f : FALLBACK_FEERATE;
    } catch {
      return FALLBACK_FEERATE;
    }
  }

  async submit(txJson: string): Promise<string> {
    const tx = kaspa.Transaction.deserializeFromSafeJSON(txJson);
    try {
      const r = await this.call((rpc) => rpc.submitTransaction({ transaction: tx, allowOrphan: false }));
      return r.transactionId;
    } finally {
      tx.free();
    }
  }

  async inMempool(txid: string): Promise<boolean> {
    try {
      await this.call((rpc) =>
        rpc.getMempoolEntry({ transactionId: txid, includeOrphanPool: false, filterTransactionPool: false }),
      );
      return true;
    } catch {
      return false;
    }
  }
}
