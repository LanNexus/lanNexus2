import { describe, expect, it } from 'bun:test';
import { compareVersions, type CompatibilityStatus } from './repos.compatibility';

describe('repository import version compatibility', () => {
  it.each<[string | null, string, CompatibilityStatus]>([
    ['1.99.99', '2.0.0', 'too_old'],
    ['2.0.99', '2.0.0', 'compatible'],
    ['2.0.0', '2.0.99', 'compatible'],
    ['2.1.0', '2.0.0', 'newer'],
    ['3.0.0', '2.9.9', 'newer'],
    ['2.0.0', '2.1.0', 'compatible'],
    [null, '2.0.0', 'unknown'],
    ['2.1', '2.0.0', 'unknown'],
    ['2.1.0-beta', '2.0.0', 'unknown'],
    ['999999999999999999999.0.0', '2.0.0', 'unknown'],
  ])('compares %s against %s', (source, local, expected) => {
    expect(compareVersions(source, local!)).toBe(expected);
  });
});