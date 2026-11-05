import { createAsyncRouter } from '../../shared/utils/async-handler';
import { validate } from '../../middleware/validate';
import { authenticate } from '../../middleware/auth';
import { authorize } from '../../shared/permissions/authorize';
import { role, ROLES } from '../../shared/permissions';
import {
  createActivitySchema,
  updateActivitySchema,
  listActivitiesSchema,
} from './activities.validation';
import {
  listActivities,
  getActivity,
  createActivity,
  updateActivity,
  deleteActivity,
  getDashboard,
} from './activities.controller';

export const activitiesRouter = createAsyncRouter();

// Dashboard (public) — must be before '/:id' to avoid collision
activitiesRouter.get('/dashboard', getDashboard);

// List & get (public)
activitiesRouter.get('/', validate(listActivitiesSchema, 'query'), listActivities);
activitiesRouter.get('/:id', getActivity);

// Write operations (moderator+)
const modPlus = authorize(role(ROLES.MODERATOR));

activitiesRouter.post('/', authenticate, modPlus, validate(createActivitySchema), createActivity);
activitiesRouter.patch('/:id', authenticate, modPlus, validate(updateActivitySchema), updateActivity);
activitiesRouter.delete('/:id', authenticate, modPlus, deleteActivity);
