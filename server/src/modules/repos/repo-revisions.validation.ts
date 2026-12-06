import { z } from 'zod';
import { repoGameParamsSchema } from './repos.validation';
import { repoServerParamsSchema } from './repos.servers.validation';

const positiveDecimal = z.string().regex(/^[1-9]\d*$/).refine(value => Number.isSafeInteger(Number(value)));
const generation = z.string().uuid();
const repoId = z.coerce.number().int().positive().safe();

export const gameRevisionListParamsSchema = repoGameParamsSchema.extend({ id: repoId }).strict();
export const serverRevisionListParamsSchema = repoServerParamsSchema.extend({ id: repoId }).strict();
export const gameRevisionParamsSchema = repoGameParamsSchema.extend({ id: repoId, generation, revision: positiveDecimal }).strict();
export const serverRevisionParamsSchema = repoServerParamsSchema.extend({ id: repoId, generation, revision: positiveDecimal }).strict();
export const revisionListQuerySchema = z.object({ before: positiveDecimal.optional() }).strict();
export const emptyRevisionQuerySchema = z.object({}).strict();
export const promoteRevisionSchema = z.object({ expectedLatestRevision: z.number().int().positive().safe() }).strict();