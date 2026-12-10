import { useSyncExternalStore } from 'react';
import { RpcChainClient, type NodeConfig, type NodeState } from '@/core/chain/rpc-chain-client';

let client: RpcChainClient | null = null;

/** The one node connection shared by all swaps. Connecting runs in the background (the Resolver takes ~20 s). */
export function startChain(config: NodeConfig): RpcChainClient {
  if (!client) {
    client = new RpcChainClient(config);
    void client.connect().catch(() => undefined);
  }
  return client;
}

export function chain(): RpcChainClient {
  if (!client) throw new Error('The Kaspa node client is not started');
  return client;
}

/** Applies a new node setting to the running connection. */
export function reconnectChain(config: NodeConfig): Promise<void> {
  return chain().connect(config);
}

/** Connects to `config` on a throwaway client and reports what it found, without touching the live connection. */
export async function testNode(config: NodeConfig): Promise<NodeState> {
  const probe = new RpcChainClient(config, { probe: true });
  try {
    await probe.connect();
  } catch {
    // The state carries the error.
  }
  const state = probe.getState();
  await probe.disconnect();
  return state;
}

const IDLE: NodeState = { status: 'idle' };
const noop = () => () => undefined;

export function useNodeState(): NodeState {
  return useSyncExternalStore(client?.subscribe ?? noop, client?.getState ?? (() => IDLE));
}
