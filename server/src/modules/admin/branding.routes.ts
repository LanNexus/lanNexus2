import { createAsyncRouter } from '../../shared/utils/async-handler';
import { getBrandingLogo, getBrandingText } from './branding';

export const brandingRouter = createAsyncRouter();

brandingRouter.get('/', async () => getBrandingLogo());
brandingRouter.get('/text', async () => getBrandingText());
