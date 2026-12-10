/** Contract spend scripts (satkas `build_spend_script`), built with the WASM ScriptBuilder. */
import { kaspa } from '@/core/wasm';

export type SpendPath = { kind: 'redeem'; secret: string } | { kind: 'refund' };

/** `<sig> <pubkey> <secret> OP_TRUE <contract>` (redeem) or `<sig> <pubkey> OP_FALSE <contract>` (refund). */
export function buildSpendScript(signature: string, xOnlyPubkey: string, contract: string, path: SpendPath): string {
  if (!/^[0-9a-f]{130}$/.test(signature)) throw new Error('Signature must be 65 bytes (64 + sighash type)');
  if (!/^[0-9a-f]{64}$/.test(xOnlyPubkey)) throw new Error('Public key must be 32 bytes');
  const O = kaspa.Opcodes;
  const sb = new kaspa.ScriptBuilder();
  try {
    sb.addData(signature).addData(xOnlyPubkey);
    if (path.kind === 'redeem') {
      if (!/^[0-9a-f]{64}$/.test(path.secret)) throw new Error('Secret must be 32 bytes');
      sb.addData(path.secret).addOp(O.OpTrue);
    } else {
      sb.addOp(O.OpFalse);
    }
    sb.addData(contract);
    return sb.drain();
  } finally {
    sb.free();
  }
}
