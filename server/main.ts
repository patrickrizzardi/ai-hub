import { startCountWorker } from './modules/library/countWorker';
import { failInterruptedClones } from './modules/projects/projects';
import { restoreHandovers } from './modules/sessions/handover';
import { restorePauses } from './modules/sessions/pause';
import { reconcileRuns } from './modules/sessions/runLog';
import { createApp } from './transport/app';

await failInterruptedClones();
// Before the hub answers anything: runs a previous process left open are closed as failed
// (modules/sessions/runLog.ts), so no session reads as running when nothing runs it.
const closed = await reconcileRuns();
if (closed > 0) console.warn(`Closed ${closed} run(s) the last hub process left open`);
// and a session paused before the restart stays paused (modules/sessions/pause.ts)
await restorePauses();
// and a session handed over before it reports to its receiver (modules/sessions/handover.ts)
await restoreHandovers();
const app = await createApp();
await app.listen();
startCountWorker();
