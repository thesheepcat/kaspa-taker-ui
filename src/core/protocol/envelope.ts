/**
 * Signed envelopes `{type, payload, pubkey, signature}` (spec §3.1), used by the maker HTTP API and by P2P.
 * Message = `${type}:${canonical(payload)}`, BLAKE2b("PersonalMessageSigningHash") + Schnorr = WASM signMessage.
 */
import { kaspa } from '@/core/wasm';
import { MakerIdentityMismatch, MakerRefusal, SignatureInvalid } from '@/core/swap/errors';
import { CanonicalJsonError, canonicalOutgoing, topLevelMembers } from './canonical';

const HEX32 = /^[0-9a-f]{64}$/;
const HEX64 = /^[0-9a-f]{128}$/;
const TYPE = /^[a-z0-9_]{1,64}$/;

/** The 32-byte x-only public key (hex) of a private key, as makers expect in `pubkey`. */
export function xOnlyPubkey(privateKeyHex: string): string {
  const pk = new kaspa.PrivateKey(privateKeyHex);
  try {
    return pk.toPublicKey().toXOnlyPublicKey().toString();
  } finally {
    pk.free();
  }
}

/** Builds the exact request text. The payload is serialized once and the envelope is assembled around that text. */
export function signEnvelope(type: string, payload: Record<string, unknown>, privateKeyHex: string): string {
  if (!TYPE.test(type)) throw new Error(`Invalid message type "${type}"`);
  const payloadText = canonicalOutgoing(payload);
  const signature = kaspa.signMessage({ message: `${type}:${payloadText}`, privateKey: privateKeyHex });
  const pubkey = xOnlyPubkey(privateKeyHex);
  return `{"type":"${type}","payload":${payloadText},"pubkey":"${pubkey}","signature":"${signature}"}`;
}

export interface VerifiedEnvelope {
  type: string;
  pubkey: string;
  /** The signed text of the payload. */
  payloadText: string;
  /** Parsed payload; validate it with a schema before use. */
  payload: unknown;
}

export interface OpenOptions {
  /** Required message type (HTTP: equal to the request type). */
  type?: string | readonly string[];
  /** Pinned signer (x-only hex). */
  pubkey?: string;
}

/**
 * Parses and verifies a raw envelope. Throws MakerRefusal for an unsigned `{"error": "..."}` answer,
 * SignatureInvalid for anything malformed or badly signed, MakerIdentityMismatch for a valid signature by another key.
 */
export function openEnvelope(raw: string, options: OpenOptions = {}): VerifiedEnvelope {
  let members;
  try {
    members = topLevelMembers(raw);
  } catch (e) {
    const detail = e instanceof CanonicalJsonError ? e.message : 'unreadable';
    throw new SignatureInvalid(`Malformed envelope: ${detail}`);
  }
  const error = members.value.get('error');
  if (error !== undefined && error !== null) {
    throw new MakerRefusal(typeof error === 'string' ? error.slice(0, 200) : 'Maker returned an error');
  }

  const type = members.value.get('type');
  const pubkey = members.value.get('pubkey');
  const signature = members.value.get('signature');
  const payloadText = members.text.get('payload');
  if (typeof type !== 'string' || !TYPE.test(type)) throw new SignatureInvalid('Envelope has no valid type');
  if (typeof pubkey !== 'string' || !HEX32.test(pubkey)) throw new SignatureInvalid('Envelope has no valid pubkey');
  if (typeof signature !== 'string' || !HEX64.test(signature)) throw new SignatureInvalid('Envelope has no signature');
  if (payloadText === undefined) throw new SignatureInvalid('Envelope has no payload');

  if (options.type !== undefined) {
    const allowed = typeof options.type === 'string' ? [options.type] : options.type;
    if (!allowed.includes(type)) throw new SignatureInvalid(`Unexpected message type "${type}"`);
  }

  let valid: boolean;
  try {
    valid = kaspa.verifyMessage({ message: `${type}:${payloadText}`, signature, publicKey: pubkey });
  } catch {
    valid = false;
  }
  if (!valid) throw new SignatureInvalid('Signature does not verify');
  if (options.pubkey !== undefined && options.pubkey.toLowerCase() !== pubkey) {
    throw new MakerIdentityMismatch('Response is signed by a different maker key');
  }
  return { type, pubkey, payloadText, payload: members.value.get('payload') };
}
