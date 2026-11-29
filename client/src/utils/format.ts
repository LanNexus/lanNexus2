/**
 * Format a byte count into a compact human-readable string.
 * Examples: 0 -> "0 B", 1536 -> "1.5 KB", 5_000_000 -> "4.8 MB".
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';

  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
  let exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  let value = bytes / 1024 ** exponent;

  // Rounding can push a value to 1024 of the current unit (1048575 bytes is
  // 1023.999 KB); roll over to the next unit in that case.
  if (value >= 1024 && exponent < units.length - 1) {
    exponent += 1;
    value = bytes / 1024 ** exponent;
  }

  // Whole numbers stay whole; fractions get one decimal place, dropping trailing zeros.
  const rounded = value >= 100 ? String(Math.round(value)) : String(Math.round(value * 10) / 10);

  return `${rounded} ${units[exponent]}`;
}

export function formatRemaining(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.ceil(seconds / 60)} min`;
  return `${(seconds / 3600).toFixed(1)} hr`;
}

/** Format an ISO timestamp as a short locale date, e.g. "Nov 2, 2026". */
export function formatDate(dateStr: string): string {
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}
