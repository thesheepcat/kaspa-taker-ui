/**
 * Encrypted vault (spec §5.3): swap records and their private keys. The file header (version + KDF parameters) is
 * authenticated as AES-GCM additional data, so it cannot be swapped for weaker parameters.
 */
import { z } from 'zod';
import { decrypt, deriveKey, DEFAULT_KDF, encrypt, newKdfParams, WrongPassword, type KdfParams } from './crypto';

export { WrongPassword };

const VaultFile = z.object({
  version: z.literal(1),
  kdf: z.object({
    name: z.literal('scrypt'),
    N: z
      .number()
      .int()
      .min(2 ** 10)
      .max(2 ** 22),
    r: z.number().int().min(1).max(32),
    p: z.number().int().min(1).max(16),
    salt: z.string().min(16),
  }),
  iv: z.string(),
  ciphertext: z.string(),
});
type VaultFile = z.infer<typeof VaultFile>;

/** Swap records are typed by the swap engine; the vault only stores them. */
export interface VaultData {
  swaps: unknown[];
}

const VaultDataSchema = z.object({ swaps: z.array(z.unknown()) });

/** Same shape as `window.taker.store` bound to the `vault` file. */
export interface VaultStorage {
  read(): Promise<{ data: string | null; backup: string | null }>;
  write(text: string): Promise<void>;
}

export class VaultCorrupt extends Error {
  constructor() {
    super('The vault file is damaged and no readable backup exists');
    this.name = 'VaultCorrupt';
  }
}

export const MIN_PASSWORD_LENGTH = 8;

const aadOf = (file: Pick<VaultFile, 'version' | 'kdf'>) => JSON.stringify({ version: file.version, kdf: file.kdf });

function parseFile(text: string | null): VaultFile | null {
  if (!text) return null;
  try {
    return VaultFile.parse(JSON.parse(text));
  } catch {
    return null;
  }
}

export type KdfCost = { N: number; r: number; p: number };

export class Vault {
  private writes: Promise<void> = Promise.resolve();

  private constructor(
    private readonly storage: VaultStorage,
    private key: CryptoKey,
    private kdf: KdfParams,
    private current: VaultData,
  ) {}

  /** 'none' on first run, 'present' when a vault file (or its backup) exists. */
  static async status(storage: VaultStorage): Promise<'none' | 'present'> {
    const { data, backup } = await storage.read();
    return data || backup ? 'present' : 'none';
  }

  static async create(storage: VaultStorage, password: string, cost: KdfCost = DEFAULT_KDF): Promise<Vault> {
    if (password.length < MIN_PASSWORD_LENGTH) throw new Error(`Use at least ${MIN_PASSWORD_LENGTH} characters`);
    if ((await Vault.status(storage)) === 'present') throw new Error('A vault already exists');
    const kdf = newKdfParams(cost);
    const vault = new Vault(storage, await deriveKey(password, kdf), kdf, { swaps: [] });
    await vault.persist();
    return vault;
  }

  /** Throws WrongPassword or VaultCorrupt. Falls back to the previous generation if the current file is damaged. */
  static async unlock(storage: VaultStorage, password: string, onProgress?: (f: number) => void): Promise<Vault> {
    const { data, backup } = await storage.read();
    const file = parseFile(data) ?? parseFile(backup);
    if (!file) throw new VaultCorrupt();
    const key = await deriveKey(password, file.kdf, onProgress);
    const plaintext = await decrypt(key, file.iv, file.ciphertext, aadOf(file));
    let content: VaultData;
    try {
      content = VaultDataSchema.parse(JSON.parse(plaintext));
    } catch {
      throw new VaultCorrupt();
    }
    return new Vault(storage, key, file.kdf, content);
  }

  get data(): VaultData {
    return this.current;
  }

  /** Applies a change and writes it before resolving (write-ahead for the swap engine). Writes are serialized. */
  update(change: (data: VaultData) => VaultData): Promise<void> {
    const run = this.writes.then(async () => {
      const next = change(this.current);
      this.current = next;
      await this.persist();
    });
    this.writes = run.catch(() => undefined);
    return run;
  }

  /** Re-derives from the stored parameters and compares by decrypting the current file. */
  async verifyPassword(password: string): Promise<boolean> {
    const { data } = await this.storage.read();
    const file = parseFile(data);
    if (!file) return false;
    try {
      const key = await deriveKey(password, file.kdf);
      await decrypt(key, file.iv, file.ciphertext, aadOf(file));
      return true;
    } catch (e) {
      if (e instanceof WrongPassword) return false;
      throw e;
    }
  }

  async changePassword(currentPassword: string, nextPassword: string, cost: KdfCost = DEFAULT_KDF): Promise<void> {
    if (nextPassword.length < MIN_PASSWORD_LENGTH) throw new Error(`Use at least ${MIN_PASSWORD_LENGTH} characters`);
    if (!(await this.verifyPassword(currentPassword))) throw new WrongPassword();
    const kdf = newKdfParams(cost);
    const key = await deriveKey(nextPassword, kdf);
    const run = this.writes.then(async () => {
      this.key = key;
      this.kdf = kdf;
      await this.persist();
    });
    this.writes = run.catch(() => undefined);
    return run;
  }

  private async persist(): Promise<void> {
    const header = { version: 1 as const, kdf: this.kdf };
    const { iv, ciphertext } = await encrypt(this.key, JSON.stringify(this.current), aadOf(header));
    await this.storage.write(JSON.stringify({ ...header, iv, ciphertext }));
  }
}
