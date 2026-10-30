import { startCountWorker } from './modules/library/countWorker';
import { failInterruptedClones } from './modules/projects/projects';
import { reconcileRuns } from './modules/sessions/runLog';
import { createApp } from './transport/app';

await failInterruptedClones();
// Before the hub answers anything: runs a previous process left open are closed as failed
// (modules/sessions/runLog.ts), so no session reads as running when nothing runs it.
const closed = await reconcileRuns();
if (closed > 0) console.warn(`Closed ${closed} run(s) the last hub process left open`);
const app = await createApp();
await app.listen();
startCountWorker();
