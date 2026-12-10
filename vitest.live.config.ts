import { defineConfig } from 'vitest/config';
import base from './vite.config';

// Live tests against mainnet makers (Tor) and a Kaspa node. Not part of `npm test`.
export default defineConfig({
  ...base,
  test: { ...base.test, include: ['tests/live/**/*.test.ts'], testTimeout: 600_000, hookTimeout: 120_000 },
});
