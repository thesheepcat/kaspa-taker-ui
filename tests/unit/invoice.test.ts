import { describe, expect, it } from 'vitest';
import { assertInvoiceUsable, decodeInvoice } from '@/core/swap/invoice';
import { InvoiceInvalid } from '@/core/swap/errors';
import { DEFAULT_KAS2SAT_MIN_INVOICE_REMAINING_S } from '@/core/swap/constants';
import { makeInvoice } from '../helpers/ln';

const now = 1_796_000_000;

describe('decodeInvoice', () => {
  it('extracts hash, amount, timestamp and expiry', () => {
    const t = makeInvoice({ sats: 5379, timestamp: now, expiry: 1800 });
    const d = decodeInvoice(`lightning:${t.invoice.toUpperCase()}`);
    expect(d.paymentHash).toBe(t.paymentHash);
    expect(d.amountSat).toBe(5379);
    expect(d.timestamp).toBe(now);
    expect(d.expiresAt).toBe(now + 1800);
  });
  it('defaults the expiry to 3600 s', () => {
    expect(decodeInvoice(makeInvoice({ sats: 1, timestamp: now }).invoice).expiry).toBe(3600);
  });
  it('rejects testnet, regtest, garbage and fractional sats', () => {
    expect(() => decodeInvoice(makeInvoice({ sats: 1, timestamp: now, network: 'testnet' }).invoice)).toThrow(
      InvoiceInvalid,
    );
    expect(() => decodeInvoice(makeInvoice({ sats: 1, timestamp: now, network: 'regtest' }).invoice)).toThrow(
      InvoiceInvalid,
    );
    expect(() => decodeInvoice('lnbc1nonsense')).toThrow(InvoiceInvalid);
    expect(() => decodeInvoice(makeInvoice({ msat: '1500', timestamp: now }).invoice)).toThrow(/whole/);
  });
  it('reports amount-less invoices', () => {
    expect(decodeInvoice(makeInvoice({ sats: null, timestamp: now }).invoice).amountSat).toBeNull();
  });
});

describe('assertInvoiceUsable', () => {
  const usable = (opts: Parameters<typeof makeInvoice>[0], satLock: number, minRemainingS?: number) =>
    assertInvoiceUsable(decodeInvoice(makeInvoice(opts).invoice), { now, satLock, minRemainingS });

  it('accepts a matching invoice (±1 sat)', () => {
    expect(() => usable({ sats: 5000, timestamp: now, expiry: 3600 }, 5001)).not.toThrow();
  });
  it('rejects amount mismatch and missing amount', () => {
    expect(() => usable({ sats: 5000, timestamp: now, expiry: 3600 }, 5002)).toThrow(/needs 5002/);
    expect(() => usable({ sats: null, timestamp: now, expiry: 3600 }, 5000)).toThrow(/no amount/);
  });
  it('rejects expiry beyond 60 minutes', () => {
    expect(() => usable({ sats: 10, timestamp: now, expiry: 3601 }, 10)).toThrow(/60 minutes/);
  });
  it('rejects expired and almost expired invoices', () => {
    expect(() => usable({ sats: 10, timestamp: now - 3600, expiry: 3600 }, 10)).toThrow(InvoiceInvalid);
    expect(() => usable({ sats: 10, timestamp: now, expiry: 149 }, 10)).toThrow(InvoiceInvalid);
    expect(() => usable({ sats: 10, timestamp: now, expiry: 150 }, 10)).not.toThrow();
  });
  it('kas2sat: needs at least 15 minutes left', () => {
    const min = DEFAULT_KAS2SAT_MIN_INVOICE_REMAINING_S;
    expect(() => usable({ sats: 10, timestamp: now, expiry: 899 }, 10, min)).toThrow(/15 minutes/);
    expect(() => usable({ sats: 10, timestamp: now, expiry: 900 }, 10, min)).not.toThrow();
  });
});
