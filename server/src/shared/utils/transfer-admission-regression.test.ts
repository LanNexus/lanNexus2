import { describe, expect, it } from 'bun:test';
import { acquireTransfer } from '@/shared/utils/transfer-admission';
import { ServiceUnavailableError } from '@/shared/errors';

describe('transfer admission', () => {
  it('rejects excess concurrent work and makes release idempotent rather than inflating capacity', () => {
    const releases: Array<() => void> = [];
    try {
      const first = acquireTransfer();
      releases.push(first, acquireTransfer());
      expect(() => acquireTransfer()).toThrow(ServiceUnavailableError);
      first();
      first();
      releases.push(acquireTransfer());
      expect(() => acquireTransfer()).toThrow(ServiceUnavailableError);
    } finally {
      for (const release of releases) release();
    }
    const first = acquireTransfer();
    const second = acquireTransfer();
    first();
    second();
  });
});
