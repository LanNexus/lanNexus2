import type { z } from 'zod';
import type { identitySecret } from '@lannexus/cloud-identity';
import type { env } from './env';

type Equal<Actual, Expected> =
  (<Value>() => Value extends Actual ? 1 : 2) extends
  (<Value>() => Value extends Expected ? 1 : 2) ? true : false;
type Assert<Value extends true> = Value;

export type EnvironmentTypeChecks = [
  Assert<Equal<z.output<typeof identitySecret>, string>>,
  Assert<Equal<typeof env.API_PREFIX, string>>,
  Assert<Equal<typeof env.PORT, number>>,
  Assert<Equal<typeof env.MDNS_ENABLED, boolean>>,
  Assert<Equal<typeof env.MDNS_INTERFACE, string | undefined>>,
];