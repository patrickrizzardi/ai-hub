import { startCountWorker } from './modules/library/countWorker';
import { failInterruptedClones } from './modules/projects/projects';
import { createApp } from './transport/app';

await failInterruptedClones();
const app = await createApp();
await app.listen();
startCountWorker();
