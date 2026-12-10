/**
 * Transaction mass and fees (spec §4.5). Mass always comes from WASM `calculateTransactionMass`; the dummy
 * transactions mirror satkas `estimate_spend_mass` / `estimate_funding_mass`.
 */
import { kaspa } from '@/core/wasm';
import { NETWORK } from '@/core/swap/constants';
import { pyRound } from '@/core/pymath';

const ZERO_TXID = '00'.repeat(32);
const P2PK_SPK = `20${'00'.repeat(32)}ac`;
const P2SH_SPK = `aa20${'00'.repeat(32)}87`;
const P2PK_SIGSCRIPT_SIZE = 66;
/** LN redeem sigscript size (6-byte millisecond locktime), satkas `P2SH_REDEEM_SIGSCRIPT_LN`. */
export const P2SH_REDEEM_SIGSCRIPT_LN = 257;
const DUMMY_HIGH_SOMPI = 10_000n * 100_000_000n;

export interface DummyInput {
  amount: bigint;
  spk: string;
  sigScriptLen: number;
}

export function dummyTransaction(inputs: DummyInput[], outputs: [bigint, string][], lockTime = 0n) {
  return new kaspa.Transaction({
    version: 0,
    inputs: inputs.map((i) => ({
      previousOutpoint: { transactionId: ZERO_TXID, index: 0 },
      signatureScript: '00'.repeat(i.sigScriptLen),
      sequence: 0n,
      sigOpCount: 1,
      utxo: {
        outpoint: { transactionId: ZERO_TXID, index: 0 },
        amount: i.amount,
        scriptPublicKey: { version: 0, script: i.spk },
        blockDaaScore: 0n,
        isCoinbase: false,
      } as unknown as kaspa.UtxoEntryReference,
    })),
    outputs: outputs.map(([value, script]) => ({ value, scriptPublicKey: { version: 0, script } })),
    lockTime,
    subnetworkId: '00'.repeat(20),
    gas: 0n,
    payload: '',
  });
}

export function transactionMass(tx: kaspa.Transaction): bigint {
  return kaspa.calculateTransactionMass(NETWORK, tx);
}

function measure(tx: kaspa.Transaction): bigint {
  try {
    return transactionMass(tx);
  } finally {
    tx.free();
  }
}

/** 1 P2SH input (redeem-sized sigscript) → 1 P2PK output. */
export function estimateSpendMass(inputSompi: bigint, outputSompi = inputSompi): bigint {
  const input = inputSompi > 0n ? inputSompi : 1n;
  const output = outputSompi > 0n ? outputSompi : 1n;
  return measure(
    dummyTransaction([{ amount: input, spk: P2SH_SPK, sigScriptLen: P2SH_REDEEM_SIGSCRIPT_LN }], [[output, P2PK_SPK]]),
  );
}

/** 1 P2PK input → P2SH contract + P2PK change, with a high dummy input so storage mass ≈ C/contract. */
export function estimateFundingMass(contractSompi: bigint): bigint {
  const contract = contractSompi > 0n ? contractSompi : 1n;
  const vin = contract + DUMMY_HIGH_SOMPI;
  return measure(
    dummyTransaction(
      [{ amount: vin, spk: P2PK_SPK, sigScriptLen: P2PK_SIGSCRIPT_SIZE }],
      [
        [contract, P2SH_SPK],
        [vin - contract, P2PK_SPK],
      ],
    ),
  );
}

/** Fee in sompi for a mass at a feerate (sompi per gram), rounded like satkas. */
export function feeFor(mass: bigint, feerate: number): bigint {
  if (!(feerate > 0) || !Number.isFinite(feerate)) throw new RangeError(`Invalid feerate ${feerate}`);
  return BigInt(pyRound(feerate * Number(mass)));
}

/** Local estimates of the maker's KAS fees (satkas `_quote_fees`), in KAS. */
export function localKasFees(kasLock: number, feerate: number): { kasSpend: number; kasFund: number } {
  const lockSompi = BigInt(Math.max(Math.trunc(kasLock * 1e8), 1));
  return {
    kasSpend: Number(feeFor(estimateSpendMass(lockSompi), feerate)) / 1e8,
    kasFund: Number(feeFor(estimateFundingMass(lockSompi), feerate)) / 1e8,
  };
}
