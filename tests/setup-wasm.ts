import { readFileSync } from 'node:fs';
import { loadKaspaSync } from '@/core/wasm';

loadKaspaSync(readFileSync(new URL('../src/wasm/kaspa/kaspa_bg.wasm', import.meta.url)));
