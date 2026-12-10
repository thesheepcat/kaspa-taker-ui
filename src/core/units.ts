import { pyRound } from './pymath';

export const SOMPI_PER_KAS = 100_000_000n;

/**
 * KAS (as the protocol's float) to sompi, exactly as satkas compares locks: `round(kas * 1e8)`.
 * Valid for amounts below ~90 million KAS (the product stays below 2^53).
 */
export function kasToSompi(kas: number): bigint {
  const v = kas * 1e8;
  if (!Number.isFinite(v) || Math.abs(v) > Number.MAX_SAFE_INTEGER)
    throw new RangeError(`KAS amount out of range: ${kas}`);
  return BigInt(pyRound(v));
}

/** Sompi to a KAS float (satkas `sompi / 1e8`). Display only; never round-trip through this for amounts. */
export function sompiToKas(sompi: bigint): number {
  return Number(sompi) / 1e8;
}

/** Exact decimal text of a sompi amount, e.g. 10000181500n → "100.001815". */
export function formatSompi(sompi: bigint): string {
  const neg = sompi < 0n;
  const abs = neg ? -sompi : sompi;
  const whole = abs / SOMPI_PER_KAS;
  const frac = (abs % SOMPI_PER_KAS).toString().padStart(8, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`;
}

/** Parses a user-typed KAS amount ("12.5") into sompi; undefined if invalid or more than 8 decimals. */
export function parseKas(text: string): bigint | undefined {
  const m = /^\s*(\d{1,11})(?:\.(\d{0,8}))?\s*$/.exec(text);
  if (!m) return undefined;
  return BigInt(m[1]!) * SOMPI_PER_KAS + BigInt((m[2] ?? '').padEnd(8, '0'));
}
