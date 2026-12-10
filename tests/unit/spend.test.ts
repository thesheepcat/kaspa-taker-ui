import { describe, expect, it } from 'vitest';
import { kaspa } from '@/core/wasm';
import { buildContract, pubkeyHash } from '@/core/swap/contract';
import { buildSpend, selectSpendUtxos, type ContractUtxo } from '@/core/swap/spend';
import { buildSpendScript } from '@/core/swap/spend-script';
import { feeFor } from '@/core/chain/mass';
import { xOnlyPubkey } from '@/core/protocol/envelope';

const ours = kaspa.Keypair.random();
const theirs = kaspa.Keypair.random();
const payout = kaspa.Keypair.random().toAddress('mainnet').toString();
const secret = '11'.repeat(32);
const secretHash = kaspa.sha256FromBinary(secret);
const locktimeMs = 1796927632000n;
const contract = buildContract({
  secretHash,
  receiverPkh: pubkeyHash(xOnlyPubkey(ours.privateKey)),
  senderPkh: pubkeyHash(xOnlyPubkey(theirs.privateKey)),
  locktimeMs,
});
const p2shSpk = (() => {
  const spk = kaspa.payToScriptHashScript(contract.script);
  return spk.script;
})();
const utxo = (amount: bigint, n = 0): ContractUtxo => ({
  transactionId: (n + 10).toString(16).padStart(2, '0').repeat(32),
  index: n,
  amount,
  blockDaaScore: 1000n,
  script: p2shSpk,
});

function decode(txJson: string) {
  return JSON.parse(txJson) as {
    lockTime: string;
    inputs: { sequence: string; sigOpCount: number; signatureScript: string }[];
    outputs: { value: string; scriptPublicKey: string }[];
  };
}

describe('buildSpend', () => {
  it('redeem: lockTime 0, sequence 0, one output of funds minus fee, satkas script layout', () => {
    const built = buildSpend({
      contract: contract.script,
      utxos: [utxo(100_00000000n)],
      privateKey: ours.privateKey,
      destination: payout,
      feerate: 1,
      path: { kind: 'redeem', secret },
    });
    const tx = decode(built.txJson);
    expect(tx.lockTime).toBe('0');
    expect(tx.inputs).toHaveLength(1);
    expect(tx.inputs[0]!.sequence).toBe('0');
    expect(tx.inputs[0]!.sigOpCount).toBe(1);
    expect(tx.outputs).toHaveLength(1);
    expect(BigInt(tx.outputs[0]!.value)).toBe(100_00000000n - built.fee);
    expect(built.fee).toBe(feeFor(built.mass, 1));
    const sig = tx.inputs[0]!.signatureScript.slice(2, 132);
    expect(tx.inputs[0]!.signatureScript).toBe(
      buildSpendScript(sig, xOnlyPubkey(ours.privateKey), contract.script, { kind: 'redeem', secret }),
    );
    expect(sig.endsWith('01')).toBe(true); // SIGHASH_ALL
    const roundTrip = kaspa.Transaction.deserializeFromSafeJSON(built.txJson);
    expect(roundTrip.id).toBe(built.txid);
    roundTrip.free();
  });

  it('refund: lockTime = contract lock time and OP_FALSE branch', () => {
    const built = buildSpend({
      contract: contract.script,
      utxos: [utxo(5_00000000n), utxo(2_00000000n, 1)],
      privateKey: theirs.privateKey,
      destination: payout,
      feerate: 2.5,
      path: { kind: 'refund' },
      locktimeMs,
    });
    const tx = decode(built.txJson);
    expect(BigInt(tx.lockTime)).toBe(locktimeMs);
    expect(tx.inputs).toHaveLength(2);
    expect(tx.inputs.every((i) => i.sequence === '0')).toBe(true);
    for (const input of tx.inputs) {
      const sig = input.signatureScript.slice(2, 132);
      expect(input.signatureScript).toBe(
        buildSpendScript(sig, xOnlyPubkey(theirs.privateKey), contract.script, { kind: 'refund' }),
      );
    }
    expect(BigInt(tx.outputs[0]!.value)).toBe(7_00000000n - built.fee);
  });

  it('refuses foreign UTXOs, a missing lock time and fees above the funds', () => {
    const base = { contract: contract.script, privateKey: ours.privateKey, destination: payout, feerate: 1 };
    expect(() =>
      buildSpend({
        ...base,
        utxos: [{ ...utxo(1_00000000n), script: '20' + '00'.repeat(32) + 'ac' }],
        path: { kind: 'redeem', secret },
      }),
    ).toThrow(/not locked/);
    expect(() => buildSpend({ ...base, utxos: [utxo(1_00000000n)], path: { kind: 'refund' } })).toThrow(/lock time/);
    expect(() =>
      buildSpend({ ...base, feerate: 1e6, utxos: [utxo(1_00000000n)], path: { kind: 'redeem', secret } }),
    ).toThrow(/fee/);
  });
});

describe('selectSpendUtxos', () => {
  it('ignores dust below min(1 KAS, lock) and keeps at most 10, largest first', () => {
    const many = Array.from({ length: 12 }, (_, i) => utxo(BigInt(i + 1) * 1_00000000n, i));
    const picked = selectSpendUtxos([utxo(99_999_999n, 20), ...many], 50_00000000n);
    expect(picked).toHaveLength(10);
    expect(picked[0]!.amount).toBe(12_00000000n);
    expect(picked.some((u) => u.amount === 99_999_999n)).toBe(false);
    expect(selectSpendUtxos([utxo(50_000n)], 40_000n)).toHaveLength(1);
  });
});
