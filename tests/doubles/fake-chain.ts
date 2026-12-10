// In-memory Kaspa chain for integration tests: UTXOs per address, a DAA score, submitted transactions.
import { kaspa } from '@/core/wasm';
import type { ChainClient, ChainInfo, ChainUtxo } from '@/core/chain/chain-client';
import { NodeUnavailable } from '@/core/swap/errors';

export interface SubmittedTx {
  txid: string;
  json: string;
  lockTime: bigint;
  inputs: { transactionId: string; index: number; signatureScript: string; sequence: bigint }[];
  outputs: { value: bigint; address: string }[];
  /** False when the transaction was "lost" (never credited): resubmitting it is then allowed. */
  accepted: boolean;
}

let counter = 0;
const fakeTxid = () => (++counter).toString(16).padStart(64, 'f');

export class FakeChain implements ChainClient {
  daa = 600_000_000n;
  rate = 100;
  readonly byAddress = new Map<string, ChainUtxo[]>();
  readonly submitted: SubmittedTx[] = [];
  /** Submits that fail before one succeeds. */
  failSubmits = 0;
  /** Whether accepted transactions credit their outputs (false = "lost" transaction). */
  acceptSubmits = true;
  down = false;

  private check() {
    if (this.down) throw new NodeUnavailable('node down');
  }

  info(): Promise<ChainInfo> {
    return Promise.resolve({
      networkId: 'mainnet',
      serverVersion: 'fake',
      hasUtxoIndex: true,
      isSynced: true,
      virtualDaaScore: this.daa,
    });
  }

  virtualDaaScore(): Promise<bigint> {
    this.check();
    return Promise.resolve(this.daa);
  }

  utxos(addresses: string[]): Promise<Map<string, ChainUtxo[]>> {
    this.check();
    return Promise.resolve(new Map(addresses.map((a) => [a, [...(this.byAddress.get(a) ?? [])]])));
  }

  feerate(): Promise<number> {
    return Promise.resolve(this.rate);
  }

  inMempool(): Promise<boolean> {
    return Promise.resolve(false);
  }

  /** Funds an address (e.g. the maker or the user paying into the contract). */
  fund(address: string, sompi: bigint): string {
    const spk = kaspa.payToAddressScript(address);
    const txid = fakeTxid();
    const list = this.byAddress.get(address) ?? [];
    list.push({ transactionId: txid, index: 0, amount: sompi, blockDaaScore: this.daa, script: spk.script });
    spk.free();
    this.byAddress.set(address, list);
    return txid;
  }

  /** Someone else (the maker) spends everything at an address. */
  sweep(address: string) {
    this.byAddress.set(address, []);
  }

  submit(txJson: string): Promise<string> {
    this.check();
    if (this.failSubmits > 0) {
      this.failSubmits--;
      return Promise.reject(new Error('RPC Server (remote error) -> transient failure'));
    }
    const tx = kaspa.Transaction.deserializeFromSafeJSON(txJson);
    const txid = tx.id;
    const inputs = tx.inputs.map((i) => ({
      transactionId: i.previousOutpoint.transactionId,
      index: i.previousOutpoint.index,
      signatureScript: i.signatureScript ?? '',
      sequence: i.sequence,
    }));
    const outputs = tx.outputs.map((o) => {
      const addr = kaspa.addressFromScriptPublicKey(o.scriptPublicKey, 'mainnet');
      return { value: o.value, address: addr!.toString(), script: o.scriptPublicKey.script };
    });
    const lockTime = tx.lockTime;
    tx.free();
    if (this.submitted.some((s) => s.txid === txid && s.accepted)) {
      return Promise.reject(new Error(`Rejected transaction ${txid}: already in the mempool`));
    }
    this.submitted.push({ txid, json: txJson, lockTime, inputs, outputs, accepted: this.acceptSubmits });
    if (this.acceptSubmits) {
      const spent = new Set(inputs.map((i) => `${i.transactionId}:${i.index}`));
      for (const [address, list] of this.byAddress) {
        this.byAddress.set(
          address,
          list.filter((u) => !spent.has(`${u.transactionId}:${u.index}`)),
        );
      }
      outputs.forEach((o, index) => {
        const list = this.byAddress.get(o.address) ?? [];
        list.push({ transactionId: txid, index, amount: o.value, blockDaaScore: this.daa, script: o.script });
        this.byAddress.set(o.address, list);
      });
    }
    return Promise.resolve(txid);
  }

  balance(address: string): bigint {
    return (this.byAddress.get(address) ?? []).reduce((s, u) => s + u.amount, 0n);
  }
}
