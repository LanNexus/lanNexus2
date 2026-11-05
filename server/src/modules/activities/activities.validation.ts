import { z } from 'zod';

const activityBaseSchema = z.object({
  title: z.string().min(1).max(255),
  description: z.string().max(5000).nullable().optional(),
  startTime: z.coerce.date(),
  endTime: z.coerce.date(),
  gameId: z.string().uuid().nullable().optional(),
  eventId: z.string().uuid().nullable().optional(),
});

export const createActivitySchema = activityBaseSchema.refine(
  (data) => data.endTime > data.startTime,
  { message: 'End time must be after start time', path: ['endTime'] },
);

export const updateActivitySchema = activityBaseSchema.partial().refine(
  (data) => {
    if (data.startTime && data.endTime) {
      return data.endTime > data.startTime;
    }
    return true;
  },
  { message: 'End time must be after start time', path: ['endTime'] },
);

export const listActivitiesSchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  perPage: z.coerce.number().int().positive().max(100).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

export type CreateActivityInput = z.infer<typeof createActivitySchema>;
export type UpdateActivityInput = z.infer<typeof updateActivitySchema>;
export type ListActivitiesQuery = z.infer<typeof listActivitiesSchema>;
