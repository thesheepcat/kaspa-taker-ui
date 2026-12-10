/** Vault cryptography (spec §5.3): scrypt from @noble/hashes, AES-256-GCM from WebCrypto. */
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';

export interface KdfParams {
  name: 'scrypt';
  N: number;
  r: number;
  p: number;
  /** base64 */
  salt: string;
}

/** Production cost: N = 2^17, r = 8, p = 1 (≈ 128 MiB, about a second). */
export const DEFAULT_KDF = { N: 2 ** 17, r: 8, p: 1 } as const;

export const toBase64 = (bytes: Uint8Array): string => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};

export const fromBase64 = (text: string): Uint8Array<ArrayBuffer> => {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
};

export function newKdfParams(cost: { N: number; r: number; p: number } = DEFAULT_KDF): KdfParams {
  return { name: 'scrypt', ...cost, salt: toBase64(randomBytes(16)) };
}

/** Derives a non-extractable AES-GCM key. `onProgress` gets 0..1. */
export async function deriveKey(
  password: string,
  kdf: KdfParams,
  onProgress?: (fraction: number) => void,
): Promise<CryptoKey> {
  if (kdf.name !== 'scrypt') throw new Error('Unsupported key derivation');
  const bytes = await scryptAsync(utf8ToBytes(password.normalize('NFKC')), fromBase64(kdf.salt), {
    N: kdf.N,
    r: kdf.r,
    p: kdf.p,
    dkLen: 32,
    maxmem: 2 ** 30,
    onProgress,
  });
  try {
    return await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
  } finally {
    bytes.fill(0);
  }
}

export async function encrypt(
  key: CryptoKey,
  plaintext: string,
  aad: string,
): Promise<{ iv: string; ciphertext: string }> {
  const iv = randomBytes(12);
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: utf8ToBytes(aad) },
    key,
    utf8ToBytes(plaintext),
  );
  return { iv: toBase64(iv), ciphertext: toBase64(new Uint8Array(data)) };
}

/** Throws `WrongPassword` when authentication fails. */
export async function decrypt(key: CryptoKey, iv: string, ciphertext: string, aad: string): Promise<string> {
  let data: ArrayBuffer;
  try {
    data = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(iv), additionalData: utf8ToBytes(aad) },
      key,
      fromBase64(ciphertext),
    );
  } catch {
    throw new WrongPassword();
  }
  return new TextDecoder().decode(data);
}

export class WrongPassword extends Error {
  constructor() {
    super('Wrong password');
    this.name = 'WrongPassword';
  }
}
