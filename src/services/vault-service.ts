import { Vault, VaultCorrupt, WrongPassword, type VaultStorage } from '@/core/vault/vault';
import { atom } from './atom';
import { bridge } from './bridge';

export type VaultPhase = 'loading' | 'new' | 'locked' | 'unlocked' | 'corrupt';

export const vaultState = atom<{ phase: VaultPhase }>({ phase: 'loading' });

let vault: Vault | null = null;

const storage: VaultStorage = {
  read: () => bridge().store.read('vault'),
  write: (text) => bridge().store.write('vault', text),
};

export async function loadVaultStatus(): Promise<void> {
  const status = await Vault.status(storage);
  vaultState.set({ phase: status === 'none' ? 'new' : 'locked' });
}

export async function createVault(password: string): Promise<void> {
  vault = await Vault.create(storage, password);
  vaultState.set({ phase: 'unlocked' });
}

/** Resolves false on a wrong password. */
export async function unlockVault(password: string, onProgress?: (f: number) => void): Promise<boolean> {
  try {
    vault = await Vault.unlock(storage, password, onProgress);
  } catch (e) {
    if (e instanceof WrongPassword) return false;
    if (e instanceof VaultCorrupt) vaultState.set({ phase: 'corrupt' });
    throw e;
  }
  vaultState.set({ phase: 'unlocked' });
  return true;
}

export function currentVault(): Vault {
  if (!vault) throw new Error('The vault is locked');
  return vault;
}

export function changeVaultPassword(current: string, next: string): Promise<void> {
  return currentVault().changePassword(current, next);
}

/** Saves a copy of the encrypted vault file. Resolves to the path, or null when cancelled. */
export function exportVault(): Promise<string | null> {
  const date = new Date().toISOString().slice(0, 10);
  return bridge().store.exportFile('vault', `kaspaswap-taker-vault-${date}.json`);
}
