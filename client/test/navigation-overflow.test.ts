import { describe, expect, test } from 'bun:test';
import { visibleNavigationCount } from '../src/utils/navigation-overflow';

describe('visibleNavigationCount', () => {
  const widths = [80, 90, 100];

  test('shows all links when they fit without a More button', () => {
    expect(visibleNavigationCount(widths, 278, 60, 4)).toBe(3);
    expect(visibleNavigationCount([], 0, 60, 4)).toBe(0);
  });

  test('reserves space for More and removes links from the end', () => {
    expect(visibleNavigationCount(widths, 277, 60, 4)).toBe(2);
    expect(visibleNavigationCount(widths, 237, 60, 4)).toBe(1);
    expect(visibleNavigationCount(widths, 143, 60, 4)).toBe(0);
    expect(visibleNavigationCount(widths, 144, 60, 4)).toBe(1);
    expect(visibleNavigationCount(widths, 238, 60, 4)).toBe(2);
  });

  test('keeps link order when later links are narrower', () => {
    expect(visibleNavigationCount([120, 20, 20], 100, 40, 4)).toBe(0);
  });
});