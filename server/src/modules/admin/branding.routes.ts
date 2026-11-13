import { createAsyncRouter } from '../../shared/utils/async-handler';
import { getBranding } from './branding';

export const brandingRouter = createAsyncRouter();

// Public: the navbar shows the server branding logo (when set) next to the
// product logo. Only the logo URL is exposed; the sign-in name stays admin-only.
brandingRouter.get('/', async () => {
  const { logoUrl } = getBranding();
  return { logoUrl };
});
