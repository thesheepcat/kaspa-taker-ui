/** `abcdef…uvwxyz` */
export function shorten(text: string, head = 6, tail = 6): string {
  return text.length <= head + tail + 1 ? text : `${text.slice(0, head)}…${text.slice(-tail)}`;
}

/** "12 s ago", "3 min ago", "2 h ago", "4 days ago". `ts` and `now` in Unix seconds. */
export function ago(ts: number, now = Date.now() / 1000): string {
  const s = Math.max(0, Math.round(now - ts));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86_400);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

/** A protocol KAS float as text with at most 8 decimals, e.g. 100.001815 → "100.001815". */
export function formatKas(kas: number): string {
  return kas.toFixed(8).replace(/\.?0+$/, '');
}

export function formatSats(sats: number): string {
  return `${sats.toLocaleString('en-US')} sats`;
}

/** "1 h 05 min", "4 min 12 s", "9 s". */
export function duration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s >= 3600) return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')} min`;
  if (s >= 60) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
  return `${s} s`;
}

/** Local wall-clock time, "14:05:09". `ms` since the epoch. */
export function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString('en-GB', { hour12: false });
}

/** Local date and time, "10 Dec 2026, 14:05". */
export function dateTime(ms: number): string {
  return new Date(ms).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}
