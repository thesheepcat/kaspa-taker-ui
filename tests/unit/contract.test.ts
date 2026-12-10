import { describe, expect, it } from 'vitest';
import { kaspa } from '@/core/wasm';
import {
  assertContractMatches,
  buildContract,
  isMainnetAddress,
  p2pkPubkey,
  p2pkPubkeyHash,
  pubkeyHash,
} from '@/core/swap/contract';
import { buildSpendScript } from '@/core/swap/spend-script';
import { ContractMismatch } from '@/core/swap/errors';
import { vectors } from '../helpers/fixtures';

describe('contract vs satkas build_contract_script / p2sh_address_from_script', () => {
  it.each(vectors.contracts)('locktime $locktimeMs', (v) => {
    const c = buildContract({
      secretHash: v.secretHash,
      receiverPkh: v.receiverPkh,
      senderPkh: v.senderPkh,
      locktimeMs: BigInt(v.locktimeMs),
    });
    expect(c.script).toBe(v.script);
    expect(c.p2shAddress).toBe(v.p2sh);
    expect(() => assertContractMatches(c, v.p2sh)).not.toThrow();
  });

  it('detects a maker announcing a different P2SH', () => {
    const v = vectors.contracts[0]!;
    const c = buildContract({ ...v, locktimeMs: BigInt(v.locktimeMs) });
    expect(() => assertContractMatches(c, vectors.contracts[1]!.p2sh)).toThrow(ContractMismatch);
  });
});

describe('addresses vs satkas p2pk_address / get_pubkey_hash', () => {
  it.each(vectors.addresses)('$address', (v) => {
    expect(isMainnetAddress(v.address)).toBe(true);
    expect(p2pkPubkey(v.address)).toBe(v.pubkey);
    expect(p2pkPubkeyHash(v.address)).toBe(v.pkh);
    expect(pubkeyHash(v.pubkey)).toBe(v.pkh);
  });

  it('refuses P2SH, ECDSA and non-mainnet counterparty addresses', () => {
    expect(() => p2pkPubkey(vectors.contracts[0]!.p2sh)).toThrow(ContractMismatch);
    const kp = kaspa.Keypair.random();
    expect(() => p2pkPubkey(kp.toAddressECDSA('mainnet').toString())).toThrow(ContractMismatch);
    expect(() => p2pkPubkey(kp.toAddress('testnet-10').toString())).toThrow(ContractMismatch);
    expect(isMainnetAddress('kaspa:qqq')).toBe(false);
    kp.free();
  });
});

describe('spend scripts vs satkas build_spend_script', () => {
  it.each(vectors.spendScripts)('refund=$refund', (v) => {
    const path = v.refund ? ({ kind: 'refund' } as const) : ({ kind: 'redeem', secret: v.secret! } as const);
    expect(buildSpendScript(v.signature, v.pubkey, v.contract, path)).toBe(v.script);
  });
});
