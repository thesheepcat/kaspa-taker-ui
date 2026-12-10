import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,
  reporter: 'list',
  projects: [
    // CI: no network, no funds. Checks that the built (or packaged) app starts and renders.
    { name: 'smoke', testMatch: /smoke\.spec\.ts$/, timeout: 90_000, expect: { timeout: 15_000 } },
    // Your machine: real Tor, real makers, Kaspa mainnet. Steps that need you are prompted.
    { name: 'mainnet', testMatch: /mainnet\/.*\.spec\.ts$/, timeout: 3 * 60 * 60_000, expect: { timeout: 60_000 } },
  ],
});
