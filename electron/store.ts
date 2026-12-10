// Named files in the user-data folder. Every write is atomic (temporary file, fsync, rename) and keeps the previous
// generation as `<name>.bak.json`, so a crash or a power cut never leaves a half-written vault.
import { open, readFile, rename, copyFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { StoreName, StoreReadResult } from './ipc-contract.js';

const NAMES: ReadonlySet<string> = new Set<StoreName>(['settings', 'peers', 'vault']);
const MAX_SIZE = 16 * 1024 * 1024;

export function assertStoreName(name: unknown): asserts name is StoreName {
  if (typeof name !== 'string' || !NAMES.has(name)) throw new Error(`Unknown store: ${String(name)}`);
}

async function readOrNull(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export class Store {
  constructor(private readonly folder: string) {}

  file(name: StoreName) {
    return path.join(this.folder, `${name}.json`);
  }

  private backup(name: StoreName) {
    return path.join(this.folder, `${name}.bak.json`);
  }

  async read(name: StoreName): Promise<StoreReadResult> {
    return { data: await readOrNull(this.file(name)), backup: await readOrNull(this.backup(name)) };
  }

  async write(name: StoreName, data: string): Promise<void> {
    if (typeof data !== 'string' || data.length > MAX_SIZE) throw new Error('Invalid data');
    const target = this.file(name);
    const temporary = `${target}.tmp`;
    const handle = await open(temporary, 'w', 0o600);
    try {
      await handle.writeFile(data, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await copyFile(target, this.backup(name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await rename(temporary, target);
    await this.syncFolder();
  }

  async exportTo(name: StoreName, destination: string): Promise<void> {
    const data = await readOrNull(this.file(name));
    if (data === null) throw new Error('Nothing to export yet');
    await writeFile(destination, data, { mode: 0o600 });
  }

  private async syncFolder() {
    if (process.platform === 'win32') return; // folders cannot be fsynced on Windows
    const handle = await open(this.folder, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }
}
