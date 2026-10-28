import { startCountWorker } from './modules/library/countWorker';
import { createApp } from './transport/app';

const app = await createApp();
await app.listen();
startCountWorker();
