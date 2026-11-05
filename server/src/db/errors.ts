/**
 * True when an error is a SQLite unique-constraint violation. Used to map
 * duplicate-key failures to a 409 Conflict response.
 */
export function isUniqueConstraintError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { code?: string; message?: string };
  return (
    e.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
    /UNIQUE constraint failed/i.test(e.message ?? '')
  );
}
