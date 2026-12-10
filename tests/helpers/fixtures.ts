import { readFileSync } from 'node:fs';

const root = new URL('../fixtures/', import.meta.url);

export function liveCapture(name: 'price_sat2kas' | 'price_kas2sat' | 'quote_sat2kas' | 'quote_kas2sat'): string {
  return readFileSync(new URL(`live/${name}.json`, root), 'utf8');
}

export interface Vectors {
  contracts: {
    secretHash: string;
    receiverPkh: string;
    senderPkh: string;
    locktimeMs: string;
    script: string;
    p2sh: string;
  }[];
  addresses: { pubkey: string; address: string; pkh: string }[];
  spendScripts: {
    refund: boolean;
    signature: string;
    pubkey: string;
    secret: string | null;
    contract: string;
    script: string;
  }[];
  masses: { sompi: string; spend: number; funding: number }[];
  locks: {
    swapType: 'sat2kas' | 'kas2sat';
    named: { kas: number } | { sat: number };
    price: number;
    fees: { kas_spend: number; btc_spend: number; ln_fee: number; kas_fund: number; btc_fund: number };
    locks: [number, number] | null;
  }[];
  canonical: { text: string; portable: boolean }[];
}

export const vectors = JSON.parse(readFileSync(new URL('vectors.json', root), 'utf8')) as Vectors;

/** Live capture time (Appendix A): quotes were valid until 1796927632/3. */
export const LIVE_NOW = 1796927600;
export const LIVE_MAKER_PUBKEY = '51f834eacf4ceb5a4ad53cd9cd62a40dc9ad02ff228cc364ca380768fda610bc';
