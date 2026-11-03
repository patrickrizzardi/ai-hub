import { startTriggerSweep } from './modules/board/triggers';
import { rerunInterrupted } from './modules/checks/runner';
import { startCountWorker } from './modules/library/countWorker';
import { failInterruptedClones } from './modules/projects/projects';
import { sweepScratch } from './modules/projects/workspace';
import { restoreHandovers } from './modules/sessions/handover';
import { restorePauses } from './modules/sessions/pause';
import { reconcileRuns } from './modules/sessions/runLog';
import { createApp } from './transport/app';

await failInterruptedClones();
// Before the hub answers anything: runs a previous process left open are closed as failed
// (modules/sessions/runLog.ts), so no session reads as running when nothing runs it.
const closed = await reconcileRuns();
if (closed > 0) console.warn(`Closed ${closed} run(s) the last hub process left open`);
// and the scratch folders of no-project sessions those runs left behind (modules/projects/workspace.ts)
await sweepScratch();
// and a session paused before the restart stays paused (modules/sessions/pause.ts)
await restorePauses();
// and a session handed over before it reports to its receiver (modules/sessions/handover.ts)
await restoreHandovers();
const app = await createApp();
await app.listen();
startCountWorker();
// parked cards whose date has come or whose watched files changed on main (modules/board/triggers.ts)
startTriggerSweep();
// acceptance check runs the last process left running are run again (modules/checks/runner.ts)
const rerun = await rerunInterrupted();
if (rerun > 0) {
  console.warn(`Running ${rerun} acceptance check run(s) the last hub process left open`);
}
