export function visibleNavigationCount(widths: number[], available: number, moreWidth: number, gap: number): number {
  const fullWidth = widths.reduce((total, width) => total + width, 0) + gap * Math.max(0, widths.length - 1);
  if (fullWidth <= available) return widths.length;

  let used = moreWidth;
  let count = 0;
  for (const width of widths) {
    if (used + gap + width > available) break;
    used += gap + width;
    count++;
  }
  return count;
}