/** Known makers (spec §3.4.4). Not secret: persisted in `peers.json`. */
import { z } from 'zod';

export const ONLINE_WINDOW_S = 300;

export const MakerEntry = z.object({
  pubkey: z.string().regex(/^[0-9a-f]{64}$/),
  p2pEndpoint: z.string().nullable(),
  /** Onion host for HTTP; only ever used with `pubkey` (identity pinning, §3.4.5). */
  swapEndpoint: z.string().nullable(),
  source: z.enum(['seed', 'gossip']),
  /** Whether a validly signed hello/ping from this key was ever received (gossip candidates are not). */
  verified: z.boolean(),
  firstSeen: z.number(),
  /** Local time (s) of the last accepted hello/ping. */
  lastSeen: z.number(),
  /** Maker `ts` of the last accepted hello/ping. */
  lastTs: z.number(),
  /** Maker `ts` of the last accepted goodbye, if it is newer than any ping since. */
  goodbyeTs: z.number().nullable(),
  failCount: z.number().int(),
  offersRaw: z.record(z.string(), z.unknown()).nullable(),
});
export type MakerEntry = z.infer<typeof MakerEntry>;

const DirectoryFile = z.object({ version: z.literal(1), makers: z.array(MakerEntry) });

export function isOnline(m: MakerEntry, now: number): boolean {
  return m.verified && m.goodbyeTs === null && m.lastSeen > 0 && now - m.lastSeen <= ONLINE_WINDOW_S;
}

export class Directory {
  private readonly makers = new Map<string, MakerEntry>();

  static parse(text: string | null): Directory {
    const dir = new Directory();
    if (!text) return dir;
    try {
      const file = DirectoryFile.parse(JSON.parse(text));
      for (const m of file.makers) dir.makers.set(m.pubkey, m);
    } catch {
      // A damaged directory only costs a fresh discovery.
    }
    return dir;
  }

  serialize(): string {
    return JSON.stringify({ version: 1, makers: [...this.makers.values()] });
  }

  get(pubkey: string): MakerEntry | undefined {
    return this.makers.get(pubkey);
  }

  all(): MakerEntry[] {
    return [...this.makers.values()];
  }

  get size(): number {
    return this.makers.size;
  }

  /** Inserts or replaces an entry. */
  put(entry: MakerEntry): void {
    this.makers.set(entry.pubkey, entry);
  }

  retain(keep: (m: MakerEntry) => boolean): void {
    for (const [key, m] of this.makers) if (!keep(m)) this.makers.delete(key);
  }

  /** Dial order (satkas `dial_stored_servers`): fewest failures first, then most recently seen. */
  dialCandidates(): MakerEntry[] {
    return this.all()
      .filter((m) => m.p2pEndpoint)
      .sort((a, b) => a.failCount - b.failCount || b.lastSeen - a.lastSeen);
  }
}
