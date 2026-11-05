import { createAsyncRouter } from '../../shared/utils/async-handler';
import { validate } from '../../middleware/validate';
import { authenticate } from '../../middleware/auth';
import { authorize } from '../../shared/permissions/authorize';
import { role, ROLES } from '../../shared/permissions';
import { z } from 'zod';
import {
  listMembers,
  addMember,
  removeMember,
  joinEvent,
  leaveEvent,
  listMyEvents,
  searchUsers,
} from './event-members.controller';

const modPlus = authorize(role(ROLES.MODERATOR));

const eventIdParam = z.object({ eventId: z.string().min(1) });

export const eventMembersRouter = createAsyncRouter();

// Public — list members for an event
eventMembersRouter.get(
  '/events/:eventId/members',
  validate(eventIdParam, 'params'),
  listMembers,
);

// Authenticated — list current user's events
eventMembersRouter.get('/my-events', authenticate, listMyEvents);

// Authenticated — self-join an event
eventMembersRouter.post(
  '/events/:eventId/join',
  authenticate,
  validate(eventIdParam, 'params'),
  joinEvent,
);

// Authenticated — self-leave an event
eventMembersRouter.delete(
  '/events/:eventId/leave',
  authenticate,
  validate(eventIdParam, 'params'),
  leaveEvent,
);

// Moderator+ — search users to add (excludes current members)
eventMembersRouter.get(
  '/events/:eventId/users',
  authenticate,
  modPlus,
  validate(eventIdParam, 'params'),
  searchUsers,
);

// Moderator+ — add a user to an event
eventMembersRouter.post(
  '/events/:eventId/members',
  authenticate,
  modPlus,
  validate(eventIdParam, 'params'),
  addMember,
);

// Moderator+ — remove a user from an event
eventMembersRouter.delete(
  '/events/:eventId/members/:userId',
  authenticate,
  modPlus,
  removeMember,
);
