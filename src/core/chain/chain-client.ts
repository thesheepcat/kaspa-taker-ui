/** What the swap engine needs from a Kaspa node (spec §5.5). */

export interface ChainUtxo {
  transactionId: string;
  index: number;
  amount: bigint;
  blockDaaScore: bigint;
  /** Script public key (hex, without version). */
  script: string;
}

export interface ChainInfo {
  networkId: string;
  serverVersion: string;
  hasUtxoIndex: boolean;
  isSynced: boolean;
  virtualDaaScore: bigint;
}

export interface ChainClient {
  info(): Promise<ChainInfo>;
  virtualDaaScore(): Promise<bigint>;
  /** UTXOs of each address (every requested address is a key). */
  utxos(addresses: string[]): Promise<Map<string, ChainUtxo[]>>;
  /** Priority feerate in sompi per gram. */
  feerate(): Promise<number>;
  /** Submits a transaction (WASM safe-JSON) and returns its id. Resolves when the node accepts it. */
  submit(txJson: string): Promise<string>;
  /** Whether the transaction is in the node's mempool. */
  inMempool(txid: string): Promise<boolean>;
}
