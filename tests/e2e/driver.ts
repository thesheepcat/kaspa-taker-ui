import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test';

/** Path of a packaged app to test instead of the development build (CI sets it). */
export const { KTU_ELECTRON } = process.env;
const LAUNCH_ATTEMPTS = 5;
const folders: string[] = [];

export function newProfile(): string {
  const folder = mkdtempSync(path.join(tmpdir(), 'ktu-e2e-'));
  folders.push(folder);
  return folder;
}

export function removeProfiles(): void {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

let axeCache: string | null = null;
function axeSource(): string {
  axeCache ??= readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
  return axeCache;
}

/** The real desktop app, with its own user-data folder. */
export class Taker {
  readonly errors: string[] = [];

  private constructor(
    readonly app: ElectronApplication,
    readonly page: Page,
  ) {
    page.on('pageerror', (error) => this.errors.push(error.message));
    // A Resolver host without CORS for our origin is skipped by the SDK, which then uses another host: the browser
    // still logs the blocked fetch and its failed load. Anything else is a real error.
    let resolverBlocked = false;
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text();
      if (/blocked by CORS policy/.test(text) && /\/v2\/kaspa\/mainnet\/any\/wrpc\//.test(text)) {
        resolverBlocked = true;
        return;
      }
      if (resolverBlocked && text === 'Failed to load resource: net::ERR_FAILED') {
        resolverBlocked = false;
        return;
      }
      this.errors.push(text);
    });
  }

  static async start(profile: string): Promise<Taker> {
    const flags = [`--user-data-dir=${profile}`];
    for (let attempt = 1; ; attempt++) {
      let app: ElectronApplication | null = null;
      try {
        app = await electron.launch(
          KTU_ELECTRON ? { executablePath: KTU_ELECTRON, args: flags } : { args: [...flags, '.'] },
        );
        return new Taker(app, await app.firstWindow());
      } catch (error) {
        await app?.close().catch(() => undefined);
        if (attempt === LAUNCH_ATTEMPTS) throw error;
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    }
  }

  /** No chance to finish anything, as in a crash or a power cut. */
  async kill(): Promise<void> {
    const child = this.app.process();
    const exited = once(child, 'exit');
    if (process.platform === 'win32') {
      try {
        execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
      } catch {
        // already gone
      }
    } else {
      child.kill('SIGKILL');
    }
    await exited;
  }

  /** First run: creates the vault and lands on Markets. Key derivation takes a few seconds. */
  async createVault(password: string): Promise<void> {
    await expect(this.heading('Create your vault')).toBeVisible();
    await this.field('Password').fill(password);
    await this.field('Repeat password').fill(password);
    await this.button('Create vault').click();
    await expect(this.heading('Markets')).toBeVisible({ timeout: 60_000 });
  }

  async unlock(password: string): Promise<void> {
    await expect(this.heading('Unlock your vault')).toBeVisible();
    await this.field('Password').fill(password);
    await this.button('Unlock').click();
  }

  async goto(name: 'Markets' | 'New swap' | 'Swaps' | 'Settings'): Promise<void> {
    await this.page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: new RegExp(`^${name}(\\s*\\d+ in progress)?$`) })
      .click(); // Swaps may carry a live-count badge
    await expect(this.heading(name)).toBeVisible();
  }

  /** Accessibility violations (axe-core) on the current page, as "rule: target" strings. */
  async axe(): Promise<string[]> {
    // Evaluated through the DevTools protocol, so the page CSP does not block it.
    await this.page.evaluate(axeSource());
    const results = await this.page.evaluate(async () => {
      const axe = (
        window as unknown as {
          axe: { run: () => Promise<{ violations: { id: string; nodes: { target: unknown[] }[] }[] }> };
        }
      ).axe;
      const r = await axe.run();
      return r.violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${JSON.stringify(n.target)}`));
    });
    return results;
  }

  close = () => this.app.close();
  button = (name: string) => this.page.getByRole('button', { name, exact: true });
  link = (name: string) => this.page.getByRole('link', { name, exact: true });
  heading = (name: string) => this.page.getByRole('heading', { name });
  field = (name: string) => this.page.getByLabel(name, { exact: true });
}
