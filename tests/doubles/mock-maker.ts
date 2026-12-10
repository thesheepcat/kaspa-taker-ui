// A satkas maker replayed in-process (maker.py behaviour for quote / init_swap), signing with its own key.
import { kaspa } from '@/core/wasm';
import { openEnvelope, signEnvelope, xOnlyPubkey } from '@/core/protocol/envelope';
import { MakerClient, type MakerTransport } from '@/core/protocol/maker-client';
import { buildContract, p2pkPubkeyHash } from '@/core/swap/contract';
import { decodeInvoice } from '@/core/swap/invoice';
import { expectedLocks, type Fees } from '@/core/swap/quote';
import { kasToSompi } from '@/core/units';
import type { FakeChain } from './fake-chain';
import { makeInvoice, type TestInvoice } from '../helpers/ln';

const ENDPOINT = `${'m'.repeat(56)}.onion`;

export interface MakerBehaviour {
  price: number;
  fees: Fees;
  /** Invoice lifetime for sat2kas (s). */
  invoiceExpiry: number;
  /** Announce a P2SH that is not the real contract. */
  wrongP2sh: boolean;
  /** Fund the sat2kas contract right after init_swap. */
  autoFund: boolean;
  /** Sign responses with a key that is not the pinned one. */
  impostor: boolean;
  /** Answer init_swap with other amounts. */
  initKasDelta: number;
}

export class MockMaker implements MakerTransport {
  readonly key: string;
  readonly pubkey: string;
  readonly address: string;
  readonly endpoint = ENDPOINT;
  behaviour: MakerBehaviour = {
    price: 50,
    fees: { kas_spend: 0.001815, btc_spend: 0, ln_fee: 20, kas_fund: 0.002047, btc_fund: 0 },
    invoiceExpiry: 3600,
    wrongP2sh: false,
    autoFund: true,
    impostor: false,
    initKasDelta: 0,
  };
  /** The last sat2kas invoice (with its preimage, as if the user's wallet paid it). */
  lastInvoice: TestInvoice | null = null;
  lastP2sh: string | null = null;
  lastKasLock = 0;
  requests: { type: string; payload: Record<string, unknown> }[] = [];

  constructor(private readonly chain: FakeChain) {
    const kp = kaspa.Keypair.random();
    this.key = kp.privateKey;
    this.address = kp.toAddress('mainnet').toString();
    kp.free();
    this.pubkey = xOnlyPubkey(this.key);
  }

  client(): MakerClient {
    return new MakerClient(this, this.endpoint, this.pubkey);
  }

  private sign(type: string, payload: Record<string, unknown>) {
    const key = this.behaviour.impostor ? kaspa.Keypair.random().privateKey : this.key;
    // satkas appends "error": null after the signed fields.
    const signed = signEnvelope(type, payload, key);
    return { status: 200, text: `${signed.slice(0, -1)},"error":null}` };
  }

  post(_endpoint: string, body: string): Promise<{ status: number; text: string }> {
    const env = openEnvelope(body);
    const payload = env.payload as Record<string, unknown>;
    this.requests.push({ type: env.type, payload });
    const now = Math.floor(Date.now() / 1000);
    const { price, fees } = this.behaviour;
    if (env.type === 'quote') {
      const named =
        payload.kas_amount != null ? { kas: payload.kas_amount as number } : { sat: payload.sat_amount as number };
      const locks = expectedLocks(payload.swap_type as 'sat2kas' | 'kas2sat', named, price, fees);
      if (!locks) return Promise.resolve({ status: 200, text: '{"error": "Failed quote"}' });
      return Promise.resolve(
        this.sign('quote', {
          type: 'swap_quote',
          kas_amount: locks[0],
          sat_amount: locks[1],
          price,
          p2p_price: Math.round(price),
          fee: fees,
          implied_kas: named.kas ?? null,
          valid_until: now + 60,
        }),
      );
    }
    if (env.type === 'init_swap') {
      const kasAmount = (payload.kas_amount as number) + this.behaviour.initKasDelta;
      const satAmount = payload.sat_amount as number;
      this.lastKasLock = kasAmount;
      if (payload.swap_type === 'sat2kas') {
        const invoice = makeInvoice({ sats: satAmount, timestamp: now, expiry: this.behaviour.invoiceExpiry });
        this.lastInvoice = invoice;
        const contract = buildContract({
          secretHash: invoice.paymentHash,
          receiverPkh: p2pkPubkeyHash(payload.receiver_address as string),
          senderPkh: p2pkPubkeyHash(this.address),
          locktimeMs: BigInt((now + this.behaviour.invoiceExpiry) * 1000),
        });
        const p2sh = this.behaviour.wrongP2sh ? this.otherP2sh() : contract.p2shAddress;
        this.lastP2sh = contract.p2shAddress;
        if (this.behaviour.autoFund) this.chain.fund(contract.p2shAddress, kasToSompi(kasAmount));
        return Promise.resolve(
          this.sign('init_swap', {
            sender_address: this.address,
            ln_invoice: invoice.invoice,
            kas_amount: kasAmount,
            sat_amount: satAmount,
            p2sh_address: p2sh,
            contract: contract.script,
          }),
        );
      }
      const decodedExpiry = this.invoiceExpiryMs(payload.ln_invoice as string);
      const contract = buildContract({
        secretHash: decodedExpiry.paymentHash,
        receiverPkh: p2pkPubkeyHash(this.address),
        senderPkh: p2pkPubkeyHash(payload.sender_address as string),
        locktimeMs: BigInt(decodedExpiry.expiresAtMs),
      });
      this.lastP2sh = contract.p2shAddress;
      return Promise.resolve(
        this.sign('init_swap', {
          receiver_address: this.address,
          kas_amount: kasAmount,
          sat_amount: satAmount,
          p2sh_address: this.behaviour.wrongP2sh ? this.otherP2sh() : contract.p2shAddress,
          contract: contract.script,
        }),
      );
    }
    return Promise.resolve({ status: 200, text: '{"error": "Method not implemented"}' });
  }

  private invoiceExpiryMs(invoice: string) {
    // Same decoder as the app; the maker would use its LN node.
    return decodeForMaker(invoice);
  }

  private otherP2sh() {
    return buildContract({
      secretHash: '00'.repeat(32),
      receiverPkh: '11'.repeat(32),
      senderPkh: '22'.repeat(32),
      locktimeMs: 1n,
    }).p2shAddress;
  }
}

function decodeForMaker(invoice: string) {
  const d = decodeInvoice(invoice);
  return { paymentHash: d.paymentHash, expiresAtMs: d.expiresAt * 1000 };
}
