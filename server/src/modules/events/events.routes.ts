import { createAsyncRouter } from '../../shared/utils/async-handler';
import { validate } from '../../middleware/validate';
import { authenticate } from '../../middleware/auth';
import { authorize } from '../../shared/permissions/authorize';
import { role, ROLES } from '../../shared/permissions';
import { handleMulterError } from '@/middleware/upload';
import { uploadEventLogo } from '@/modules/events/events.logo';
import {
  createEventSchema,
  updateEventSchema,
  listEventsSchema,
} from './events.validation';
import {
  listEvents,
  getEvent,
  createEvent,
  updateEvent,
  deleteEvent,
  getEventActivities,
} from './events.controller';

export const eventsRouter = createAsyncRouter();

// List & get (public)
eventsRouter.get('/', validate(listEventsSchema, 'query'), listEvents);
eventsRouter.get('/:id', getEvent);

// Get activities for an event (public)
eventsRouter.get('/:id/activities', getEventActivities);

// Write operations (moderator+)
const modPlus = authorize(role(ROLES.MODERATOR));

eventsRouter.post('/', authenticate, modPlus, uploadEventLogo, handleMulterError, validate(createEventSchema), createEvent);
eventsRouter.patch('/:id', authenticate, modPlus, uploadEventLogo, handleMulterError, validate(updateEventSchema), updateEvent);
eventsRouter.delete('/:id', authenticate, modPlus, deleteEvent);
