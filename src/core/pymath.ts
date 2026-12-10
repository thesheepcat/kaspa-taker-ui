/**
 * Python float semantics needed by the quote identities (spec §4.4). JS and Python share IEEE doubles, so `/`, `*`,
 * `math.floor` and `math.ceil` already agree; only `round()` differs (Python rounds half to even).
 */

/** Python `round(x)` for a float: nearest integer, ties to even. */
export function pyRound(x: number): number {
  if (!Number.isFinite(x)) throw new RangeError('pyRound: not finite');
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff < 0.5) return floor;
  if (diff > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}
