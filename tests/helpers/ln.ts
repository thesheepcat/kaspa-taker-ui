// Signed bolt11 invoices for tests (bitcoinjs `bolt11`, dev dependency only).
import bolt11 from 'bolt11';
import { createHash, randomBytes } from 'node:crypto';

const NODE_KEY = 'e126f68f7eafcc8b74f54d269fe206be715000f94dac067d1c04a8ca3b2db734';

export interface TestInvoice {
  invoice: string;
  preimage: string;
  paymentHash: string;
}

export function makeInvoice(opts: {
  sats?: number | null;
  msat?: string;
  timestamp: number;
  expiry?: number;
  network?: 'bitcoin' | 'testnet' | 'regtest';
}): TestInvoice {
  const preimage = randomBytes(32).toString('hex');
  const paymentHash = createHash('sha256').update(Buffer.from(preimage, 'hex')).digest('hex');
  const networks = {
    bitcoin: { bech32: 'bc', pubKeyHash: 0x00, scriptHash: 0x05, validWitnessVersions: [0, 1] },
    testnet: { bech32: 'tb', pubKeyHash: 0x6f, scriptHash: 0xc4, validWitnessVersions: [0, 1] },
    regtest: { bech32: 'bcrt', pubKeyHash: 0x6f, scriptHash: 0xc4, validWitnessVersions: [0, 1] },
  };
  const tags: { tagName: string; data: unknown }[] = [
    { tagName: 'payment_hash', data: paymentHash },
    { tagName: 'payment_secret', data: randomBytes(32).toString('hex') },
    { tagName: 'description', data: 'test' },
    { tagName: 'feature_bits', data: { word_length: 4, payment_secret: { required: true } } },
  ];
  if (opts.expiry !== undefined) tags.push({ tagName: 'expire_time', data: opts.expiry });
  const encoded = bolt11.encode(
    {
      network: networks[opts.network ?? 'bitcoin'],
      ...(opts.msat !== undefined ? { millisatoshis: opts.msat } : opts.sats != null ? { satoshis: opts.sats } : {}),
      timestamp: opts.timestamp,
      tags,
    } as bolt11.PaymentRequestObject,
    false,
  );
  const signed = bolt11.sign(encoded, NODE_KEY);
  return { invoice: signed.paymentRequest!, preimage, paymentHash };
}
