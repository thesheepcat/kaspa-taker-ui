/** User settings (`settings.json`, not secret). Every field falls back to its default when missing or invalid. */
import { z } from 'zod';
import {
  DEFAULT_KAS2SAT_MIN_INVOICE_REMAINING_S,
  DEFAULT_MIN_DAA_CONFIRMATIONS,
  LN_FEE_CAP_MIN_SATS,
  LN_FEE_CAP_RATIO,
} from './swap/constants';

/** satkas `P2P_SEED_NODES`. */
export const DEFAULT_SEEDS = [
  'exlg6u3252bnzit7mgia3tpb2yctafmo3wbev72pwmxeqg7jiywsx2yd.onion:48888',
  'mgipaoe5skumwnaiep6upojid6pk5xqupya7jcen22uhgaje2yty7mqd.onion:48889',
  'zca474adco66rxxg4ctt5apwwqcoljc6tpww5vjb3z3uvygireblesyd.onion:48890',
];

export const ONION_P2P_ENDPOINT = /^[a-z2-7]{56}\.onion:([1-9]\d{0,4})$/;
export const TOR_HOST = /^[a-zA-Z0-9.\-:[\]]{1,253}$/;

const Tor = z.object({
  host: z.string().regex(TOR_HOST),
  port: z.number().int().min(1).max(65535),
});

const Node = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('resolver') }),
  z.object({
    kind: z.literal('custom'),
    url: z.string().regex(/^wss?:\/\/.+/),
    encoding: z.enum(['borsh', 'json']),
  }),
]);

export const Settings = z.object({
  version: z.literal(1).catch(1),
  tor: Tor.catch({ host: '127.0.0.1', port: 9050 }),
  seeds: z.array(z.string().regex(ONION_P2P_ENDPOINT)).max(20).catch(DEFAULT_SEEDS),
  node: Node.catch({ kind: 'resolver' }),
  /** Where maker offers come from: satkas P2P over Tor, or a local p2p-market-discovery node over JSON-RPC. */
  discovery: z.enum(['satkas', 'offers-node']).catch('satkas'),
  offersNodeUrl: z
    .string()
    .regex(/^wss?:\/\/[^\s]+$/)
    .catch('ws://127.0.0.1:9470'),
  minDaaConfirmations: z.number().int().min(10).max(10_000).catch(DEFAULT_MIN_DAA_CONFIRMATIONS),
  kas2satMinInvoiceMinutes: z
    .number()
    .int()
    .min(5)
    .max(55)
    .catch(DEFAULT_KAS2SAT_MIN_INVOICE_REMAINING_S / 60),
  lnFeeCapMinSats: z.number().int().min(0).max(100_000).catch(LN_FEE_CAP_MIN_SATS),
  lnFeeCapPercent: z
    .number()
    .min(0)
    .max(20)
    .catch(LN_FEE_CAP_RATIO * 100),
  theme: z.enum(['system', 'light', 'dark']).catch('system'),
});
export type Settings = z.infer<typeof Settings>;

export const DEFAULT_SETTINGS: Settings = Settings.parse({});

export function parseSettings(text: string | null): Settings {
  if (!text) return DEFAULT_SETTINGS;
  try {
    const raw: unknown = JSON.parse(text);
    return Settings.parse(raw && typeof raw === 'object' ? raw : {});
  } catch {
    return DEFAULT_SETTINGS;
  }
}
