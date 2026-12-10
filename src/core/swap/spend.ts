/**
 * Redeem / refund transactions (spec §4.2, port of `AtomicSwap.spend_contract`), assembled and signed with the WASM SDK.
 */
import { kaspa } from '@/core/wasm';
import { feeFor, transactionMass } from '@/core/chain/mass';
import { xOnlyPubkey } from '@/core/protocol/envelope';
import { MAX_SPEND_UTXOS } from './constants';
import { isMainnetAddress, p2shAddress } from './contract';
import { buildSpendScript, type SpendPath } from './spend-script';

export interface ContractUtxo {
  transactionId: string;
  index: number;
  amount: bigint;
  blockDaaScore: bigint;
  /** Script public key of the contract (P2SH), hex without version. */
  script: string;
}

export interface SpendParams {
  contract: string;
  utxos: ContractUtxo[];
  /** Our contract key (hex); its pubkey hash is the contract's receiver (redeem) or sender (refund). */
  privateKey: string;
  destination: string;
  /** sompi per gram. */
  feerate: number;
  path: SpendPath;
  /** Refund only: the contract lock time (ms). */
  locktimeMs?: bigint;
}

export interface BuiltSpend {
  txid: string;
  fee: bigint;
  mass: bigint;
  amount: bigint;
  /** WASM safe-JSON serialization; rebroadcast exactly these bytes (`Transaction.deserializeFromSafeJSON`). */
  txJson: string;
}

const DUMMY_SIGNATURE = '00'.repeat(65);
const OUTPUT_DUST_SOMPI = 20_000n;

/** Contract UTXOs worth spending: dust below `min(1 KAS, lock)` ignored, at most 10 (largest first). */
export function selectSpendUtxos(utxos: ContractUtxo[], lockSompi: bigint): ContractUtxo[] {
  const dust = lockSompi < 100_000_000n ? lockSompi : 100_000_000n;
  return utxos
    .filter((u) => u.amount >= dust)
    .sort((a, b) => (a.amount === b.amount ? 0 : a.amount > b.amount ? -1 : 1))
    .slice(0, MAX_SPEND_UTXOS);
}

export function buildSpend(p: SpendParams): BuiltSpend {
  if (p.utxos.length === 0) throw new Error('Nothing to spend');
  if (p.utxos.length > MAX_SPEND_UTXOS) throw new Error('Too many inputs');
  if (!isMainnetAddress(p.destination)) throw new Error('Invalid destination address');
  const refund = p.path.kind === 'refund';
  if (refund && (p.locktimeMs === undefined || p.locktimeMs <= 0n)) throw new Error('Refund needs the lock time');

  const spk = kaspa.payToScriptHashScript(p.contract);
  const contractSpk = spk.script;
  spk.free();
  for (const u of p.utxos) {
    if (u.script !== contractSpk) throw new Error(`UTXO ${u.transactionId}:${u.index} is not locked by this contract`);
  }
  // Sanity: the script really hashes to a mainnet P2SH.
  p2shAddress(p.contract);

  const pubkey = xOnlyPubkey(p.privateKey);
  const total = p.utxos.reduce((s, u) => s + u.amount, 0n);
  const destSpk = kaspa.payToAddressScript(p.destination);
  const outputScript = { version: destSpk.version, script: destSpk.script };
  destSpk.free();

  const dummyScript = buildSpendScript(DUMMY_SIGNATURE, pubkey, p.contract, p.path);
  const make = (value: bigint, sigScripts: string[]) =>
    new kaspa.Transaction({
      version: 0,
      inputs: p.utxos.map((u, i) => ({
        previousOutpoint: { transactionId: u.transactionId, index: u.index },
        signatureScript: sigScripts[i]!,
        sequence: 0n,
        sigOpCount: 1,
        utxo: {
          outpoint: { transactionId: u.transactionId, index: u.index },
          amount: u.amount,
          scriptPublicKey: { version: 0, script: u.script },
          blockDaaScore: u.blockDaaScore,
          isCoinbase: false,
        } as unknown as kaspa.UtxoEntryReference,
      })),
      outputs: [{ value, scriptPublicKey: outputScript }],
      lockTime: refund ? p.locktimeMs! : 0n,
      subnetworkId: '00'.repeat(20),
      gas: 0n,
      payload: '',
    });

  // Storage mass depends on the output value, so settle the fee by iterating (converges in 1–2 rounds).
  let fee = 0n;
  let mass: bigint;
  for (let round = 0; round < 4; round++) {
    const value = total - fee;
    if (value < OUTPUT_DUST_SOMPI) throw new Error('Contract funds do not cover the network fee');
    const probe = make(
      value,
      p.utxos.map(() => dummyScript),
    );
    try {
      mass = transactionMass(probe);
    } finally {
      probe.free();
    }
    const needed = feeFor(mass, p.feerate);
    if (needed <= fee) break;
    fee = needed;
  }
  const amount = total - fee;
  if (amount < OUTPUT_DUST_SOMPI) throw new Error('Contract funds do not cover the network fee');

  const tx = make(
    amount,
    p.utxos.map(() => ''),
  );
  const key = new kaspa.PrivateKey(p.privateKey);
  try {
    const scripts = p.utxos.map((_, i) => {
      const pushed = kaspa.createInputSignature(tx, i, key, kaspa.SighashType.All);
      // `<OP_DATA65> <64-byte signature><sighash type>`
      if (!pushed.startsWith('41') || pushed.length !== 132) throw new Error('Unexpected signature format');
      return buildSpendScript(pushed.slice(2), pubkey, p.contract, p.path);
    });
    const inputs = tx.inputs;
    inputs.forEach((input, i) => {
      input.signatureScript = scripts[i]!;
    });
    tx.inputs = inputs;
    const finalMass = transactionMass(tx);
    if (feeFor(finalMass, p.feerate) > fee) throw new Error('Signed transaction is heavier than estimated');
    tx.finalize();
    return { txid: tx.id, fee, mass: finalMass, amount, txJson: tx.serializeToSafeJSON() };
  } finally {
    key.free();
    tx.free();
  }
}
