/**
 * HTLC contract (spec §4.1), built with the WASM ScriptBuilder. Byte-identical to satkas `build_contract_script`.
 */
import { blake2b } from '@noble/hashes/blake2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { kaspa } from '@/core/wasm';
import { ADDRESS_PREFIX, NETWORK } from './constants';
import { ContractMismatch } from './errors';

const HEX32 = /^[0-9a-f]{64}$/;

export interface ContractParams {
  /** SHA-256 payment hash of the LN invoice (hex). */
  secretHash: string;
  /** BLAKE2b-256 of the redeemer's x-only pubkey (hex). */
  receiverPkh: string;
  /** BLAKE2b-256 of the refunder's x-only pubkey (hex). */
  senderPkh: string;
  /** Refund lock time: the invoice expiry in milliseconds. */
  locktimeMs: bigint;
}

export interface Contract {
  script: string;
  p2shAddress: string;
}

/** satkas `get_pubkey_hash`: BLAKE2b-256 of the 32-byte x-only pubkey. */
export function pubkeyHash(xOnlyPubkeyHex: string): string {
  if (!HEX32.test(xOnlyPubkeyHex)) throw new Error('Expected a 32-byte x-only public key');
  return bytesToHex(blake2b(hexToBytes(xOnlyPubkeyHex), { dkLen: 32 }));
}

/** True for a valid mainnet address of any kind. */
export function isMainnetAddress(address: string): boolean {
  try {
    if (!kaspa.Address.validate(address)) return false;
    const a = new kaspa.Address(address);
    try {
      return a.prefix === ADDRESS_PREFIX;
    } finally {
      a.free();
    }
  } catch {
    return false;
  }
}

/** The x-only pubkey (hex) of a mainnet P2PK Schnorr address (version 0); throws for any other address. */
export function p2pkPubkey(address: string): string {
  if (!isMainnetAddress(address)) throw new ContractMismatch(`Not a mainnet address: ${address}`);
  const a = new kaspa.Address(address);
  try {
    if (a.version !== 'PubKey') throw new ContractMismatch('Counterparty address is not a P2PK Schnorr address');
    const x = kaspa.XOnlyPublicKey.fromAddress(a);
    try {
      return x.toString();
    } finally {
      x.free();
    }
  } finally {
    a.free();
  }
}

export function p2pkPubkeyHash(address: string): string {
  return pubkeyHash(p2pkPubkey(address));
}

export function buildContract(p: ContractParams): Contract {
  for (const [k, v] of [
    ['secretHash', p.secretHash],
    ['receiverPkh', p.receiverPkh],
    ['senderPkh', p.senderPkh],
  ] as const) {
    if (!HEX32.test(v)) throw new Error(`${k} must be 32 bytes of lowercase hex`);
  }
  if (p.locktimeMs <= 0n) throw new Error('locktime must be positive');
  const O = kaspa.Opcodes;
  const sb = new kaspa.ScriptBuilder();
  try {
    sb.addOp(O.OpIf)
      .addOp(O.OpSize)
      .addOp(O.OpData1)
      .addOp(O.OpData32)
      .addOp(O.OpEqualVerify)
      .addOp(O.OpSHA256)
      .addData(p.secretHash)
      .addOp(O.OpEqualVerify)
      .addOp(O.OpDup)
      .addOp(O.OpBlake2b)
      .addData(p.receiverPkh)
      .addOp(O.OpElse)
      .addLockTime(p.locktimeMs)
      .addOp(O.OpCheckLockTimeVerify)
      .addOp(O.OpDup)
      .addOp(O.OpBlake2b)
      .addData(p.senderPkh)
      .addOp(O.OpEndIf)
      .addOp(O.OpEqualVerify)
      .addOp(O.OpCheckSig);
    const script = sb.drain();
    return { script, p2shAddress: p2shAddress(script) };
  } finally {
    sb.free();
  }
}

export function p2shAddress(script: string): string {
  const spk = kaspa.payToScriptHashScript(script);
  const addr = kaspa.addressFromScriptPublicKey(spk, NETWORK);
  if (!addr) throw new Error('Cannot derive the P2SH address');
  try {
    return addr.toString();
  } finally {
    addr.free();
  }
}

/** satkas `ContractMismatch`: the P2SH the maker announced must be the one we derive. */
export function assertContractMatches(contract: Contract, announcedP2sh: string): void {
  if (contract.p2shAddress !== announcedP2sh) {
    throw new ContractMismatch(`Derived ${contract.p2shAddress}, maker announced ${announcedP2sh}`);
  }
}
