import { ServiceUnavailableError } from '@/shared/errors';

let active = 0;
const leases = new WeakSet<TransferLease>();
export interface TransferLease { release(): void }

export function acquireTransferLease(): TransferLease {
  const release = acquireTransfer();
  const lease: TransferLease = { release() { leases.delete(lease); release(); } };
  leases.add(lease);
  return lease;
}

export function assertTransferLease(lease: TransferLease): void {
  if (!leases.has(lease)) throw new ServiceUnavailableError('Transfer admission lease is no longer active');
}
/** Bound disk-heavy transfers per process; reject rather than queue unbounded work. */
export function acquireTransfer(): () => void {
  if (active >= 2) throw new ServiceUnavailableError('Transfer capacity is busy; try again later');
  active++;
  let released = false;
  return () => { if (!released) { released = true; active--; } };
}
