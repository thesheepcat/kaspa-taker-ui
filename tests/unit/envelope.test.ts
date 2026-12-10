import { describe, expect, it } from 'vitest';
import { kaspa } from '@/core/wasm';
import { openEnvelope, signEnvelope, xOnlyPubkey } from '@/core/protocol/envelope';
import { MakerIdentityMismatch, MakerRefusal, SignatureInvalid } from '@/core/swap/errors';
import { LIVE_MAKER_PUBKEY, liveCapture } from '../helpers/fixtures';

const captures = ['price_sat2kas', 'price_kas2sat', 'quote_sat2kas', 'quote_kas2sat'] as const;

describe('openEnvelope on live maker responses', () => {
  it.each(captures)('%s verifies against the pinned maker key', (name) => {
    const raw = liveCapture(name);
    const env = openEnvelope(raw, { type: name.split('_')[0]!, pubkey: LIVE_MAKER_PUBKEY });
    expect(env.pubkey).toBe(LIVE_MAKER_PUBKEY);
    expect(env.payload).toBeTypeOf('object');
  });

  it('rejects a tampered payload value', () => {
    const raw = liveCapture('quote_sat2kas').replace('"sat_amount": 5379', '"sat_amount": 5378');
    expect(raw).not.toBe(liveCapture('quote_sat2kas'));
    expect(() => openEnvelope(raw)).toThrow(SignatureInvalid);
  });

  it('rejects a changed type', () => {
    const raw = liveCapture('quote_sat2kas').replace('"type": "quote"', '"type": "price"');
    expect(() => openEnvelope(raw)).toThrow(SignatureInvalid);
  });

  it('rejects an unexpected type even when signed', () => {
    expect(() => openEnvelope(liveCapture('quote_sat2kas'), { type: 'init_swap' })).toThrow(SignatureInvalid);
  });

  it('reports a valid signature by another key as an identity mismatch', () => {
    expect(() => openEnvelope(liveCapture('quote_sat2kas'), { pubkey: 'ab'.repeat(32) })).toThrow(
      MakerIdentityMismatch,
    );
  });

  it('rejects a substituted pubkey', () => {
    const raw = liveCapture('quote_sat2kas').replace(LIVE_MAKER_PUBKEY, 'ab'.repeat(32));
    expect(() => openEnvelope(raw)).toThrow(SignatureInvalid);
  });

  it('surfaces unsigned maker errors as refusals', () => {
    expect(() => openEnvelope('{"error": "Failed quote"}')).toThrow(MakerRefusal);
    expect(() => openEnvelope('Nope')).toThrow(SignatureInvalid);
  });
});

describe('signEnvelope', () => {
  it('produces a request that verifies and carries the x-only key', () => {
    const kp = kaspa.Keypair.random();
    const body = signEnvelope('quote', { swap_type: 'kas2sat', kas_amount: 100.5, sat_amount: null }, kp.privateKey);
    const env = openEnvelope(body, { type: 'quote', pubkey: xOnlyPubkey(kp.privateKey) });
    expect(env.payloadText).toBe('{"swap_type":"kas2sat","kas_amount":100.5,"sat_amount":null}');
    expect(xOnlyPubkey(kp.privateKey)).toBe(kp.publicKey.slice(2));
    kp.free();
  });

  it('refuses payloads Python would re-serialize differently', () => {
    const kp = kaspa.Keypair.random();
    expect(() => signEnvelope('quote', { kas_amount: 0.00001 }, kp.privateKey)).toThrow();
    kp.free();
  });
});
