import { describe, expect, it } from 'vitest';
import { Vault, VaultCorrupt, WrongPassword, type VaultStorage } from '@/core/vault/vault';

const FAST = { N: 2 ** 10, r: 8, p: 1 };

function memoryStorage() {
  const state = { data: null as string | null, backup: null as string | null, writes: 0 };
  const storage: VaultStorage = {
    read: () => Promise.resolve({ data: state.data, backup: state.backup }),
    write: (text) => {
      state.backup = state.data;
      state.data = text;
      state.writes++;
      return Promise.resolve();
    },
  };
  return { storage, state };
}

describe('Vault', () => {
  it('creates, persists encrypted, and unlocks with the right password only', async () => {
    const { storage, state } = memoryStorage();
    expect(await Vault.status(storage)).toBe('none');
    const v = await Vault.create(storage, 'correct horse', FAST);
    await v.update((d) => ({ ...d, swaps: [{ id: 'a', secretKey: 'deadbeef' }] }));
    expect(state.data).not.toContain('deadbeef');
    expect(await Vault.status(storage)).toBe('present');

    const again = await Vault.unlock(storage, 'correct horse');
    expect(again.data.swaps).toEqual([{ id: 'a', secretKey: 'deadbeef' }]);
    await expect(Vault.unlock(storage, 'wrong horse')).rejects.toBeInstanceOf(WrongPassword);
  });

  it('refuses short passwords and a second vault', async () => {
    const { storage } = memoryStorage();
    await expect(Vault.create(storage, 'short', FAST)).rejects.toThrow(/at least/);
    await Vault.create(storage, 'long enough', FAST);
    await expect(Vault.create(storage, 'long enough', FAST)).rejects.toThrow(/exists/);
  });

  it('detects a tampered header (KDF parameters are authenticated)', async () => {
    const { storage, state } = memoryStorage();
    await Vault.create(storage, 'correct horse', FAST);
    const file = JSON.parse(state.data!) as { kdf: { r: number } };
    file.kdf.r = 4;
    state.data = JSON.stringify(file);
    state.backup = null;
    await expect(Vault.unlock(storage, 'correct horse')).rejects.toBeInstanceOf(WrongPassword);
  });

  it('falls back to the backup when the current file is damaged', async () => {
    const { storage, state } = memoryStorage();
    const v = await Vault.create(storage, 'correct horse', FAST);
    await v.update(() => ({ swaps: [1] }));
    state.data = '{"truncated';
    const restored = await Vault.unlock(storage, 'correct horse');
    expect(restored.data.swaps).toEqual([]);
    state.backup = null;
    await expect(Vault.unlock(storage, 'correct horse')).rejects.toBeInstanceOf(VaultCorrupt);
  });

  it('serializes writes and changes the password', async () => {
    const { storage, state } = memoryStorage();
    const v = await Vault.create(storage, 'first password', FAST);
    await Promise.all([1, 2, 3].map((n) => v.update((d) => ({ swaps: [...d.swaps, n] }))));
    expect(v.data.swaps).toEqual([1, 2, 3]);
    expect(state.writes).toBe(4);

    await expect(v.changePassword('nope nope', 'second password', FAST)).rejects.toBeInstanceOf(WrongPassword);
    await v.changePassword('first password', 'second password', FAST);
    expect(await v.verifyPassword('second password')).toBe(true);
    expect(await v.verifyPassword('first password')).toBe(false);
    const reopened = await Vault.unlock(storage, 'second password');
    expect(reopened.data.swaps).toEqual([1, 2, 3]);
  });
});
