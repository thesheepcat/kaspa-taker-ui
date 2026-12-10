import { describe, expect, it } from 'vitest';
import { DEFAULT_SEEDS, DEFAULT_SETTINGS, parseSettings } from '@/core/settings';

describe('settings', () => {
  it('defaults', () => {
    expect(DEFAULT_SETTINGS.tor).toEqual({ host: '127.0.0.1', port: 9050 });
    expect(DEFAULT_SETTINGS.seeds).toEqual(DEFAULT_SEEDS);
    expect(DEFAULT_SETTINGS.kas2satMinInvoiceMinutes).toBe(15);
    expect(DEFAULT_SETTINGS.lnFeeCapMinSats).toBe(20);
    expect(DEFAULT_SETTINGS.lnFeeCapPercent).toBe(2);
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('garbage')).toEqual(DEFAULT_SETTINGS);
  });
  it('keeps valid fields and replaces invalid ones', () => {
    const s = parseSettings(
      JSON.stringify({ tor: { host: '10.0.0.2', port: 9150 }, seeds: ['http://evil.example:80'], theme: 'dark' }),
    );
    expect(s.tor).toEqual({ host: '10.0.0.2', port: 9150 });
    expect(s.seeds).toEqual(DEFAULT_SEEDS);
    expect(s.theme).toBe('dark');
  });
});
