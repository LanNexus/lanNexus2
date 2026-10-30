import { createApp } from './app';
import { env } from './config';

const app = createApp();

app.listen(env.PORT, () => {
  console.log(`Server running on http://localhost:${env.PORT}${env.API_PREFIX}`);
});
