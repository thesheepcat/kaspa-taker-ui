/**
 * Maker offers as advertised in `server_hello` / `server_ping`: per side, tiers of `{price, min_amount, max_amount}`.
 * The amounts are KAS and the price is sats per KAS (satkas maker.py: `price, min_kas, max_kas`; a request is accepted
 * when its implied KAS falls inside a tier). The advertised price is rounded: the quote has the exact one.
 */
import { z } from 'zod';
import type { SwapType } from '@/core/protocol/schemas';

const Tier = z.object({
  price: z.number().finite().positive(),
  min_amount: z.number().finite().nonnegative(),
  max_amount: z.number().finite().positive(),
});
export type OfferTier = z.infer<typeof Tier>;

export interface OfferRange {
  minKas: number;
  maxKas: number;
  /** Advertised (rounded) sat/KAS prices: lowest and highest. */
  minPrice: number;
  maxPrice: number;
  tiers: OfferTier[];
}

/** The valid tiers for one side, lowest amounts first; malformed tiers are dropped. */
export function offerTiers(offersRaw: Record<string, unknown> | null | undefined, side: SwapType): OfferTier[] {
  const list = offersRaw?.[side];
  if (!Array.isArray(list)) return [];
  return list
    .flatMap((t) => {
      const r = Tier.safeParse(t);
      return r.success && r.data.min_amount <= r.data.max_amount ? [r.data] : [];
    })
    .sort((a, b) => a.min_amount - b.min_amount);
}

export function offerRange(offersRaw: Record<string, unknown> | null | undefined, side: SwapType): OfferRange | null {
  const tiers = offerTiers(offersRaw, side);
  if (tiers.length === 0) return null;
  return {
    minKas: Math.min(...tiers.map((t) => t.min_amount)),
    maxKas: Math.max(...tiers.map((t) => t.max_amount)),
    minPrice: Math.min(...tiers.map((t) => t.price)),
    maxPrice: Math.max(...tiers.map((t) => t.price)),
    tiers,
  };
}

/** Whether `kas` falls inside one of the tiers (gaps between tiers are refused by the maker). */
export function kasInOffer(range: OfferRange, kas: number): boolean {
  return range.tiers.some((t) => kas >= t.min_amount && kas <= t.max_amount);
}

/** KAS implied by a sat amount at the advertised prices: [at the highest price, at the lowest]. */
export function impliedKasRange(range: OfferRange, sats: number): [number, number] {
  return [sats / range.maxPrice, sats / range.minPrice];
}

/**
 * Tiers from a maker's `price` reply (satkas `query_price`): the whole book as `offers` {int_price: [price, min_kas,
 * max_kas]}, or one level as `price` [price, min_kas, max_kas]. Malformed levels are dropped; null when none is left.
 */
export function tiersFromPriceReply(payload: unknown): OfferTier[] | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as { offers?: unknown; price?: unknown };
  const levels: unknown[] =
    p.offers && typeof p.offers === 'object' ? Object.values(p.offers) : Array.isArray(p.price) ? [p.price] : [];
  const tiers = levels.flatMap((l) => {
    if (!Array.isArray(l) || l.length < 3) return [];
    const [price, min, max] = l as unknown[];
    const r = Tier.safeParse({ price, min_amount: min, max_amount: max });
    return r.success && r.data.min_amount <= r.data.max_amount ? [r.data] : [];
  });
  return tiers.length > 0 ? tiers.sort((a, b) => a.min_amount - b.min_amount) : null;
}
