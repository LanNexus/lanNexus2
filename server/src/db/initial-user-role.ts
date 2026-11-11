import { sql } from 'drizzle-orm';

export function initialUserRole() {
  return sql<string>`CASE
    WHEN NOT EXISTS (SELECT 1 FROM users WHERE email IS NOT NULL) THEN 'admin'
    ELSE 'user'
  END`;
}
