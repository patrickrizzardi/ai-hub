import { closeInterruptedBackup, startBackupScheduler } from './modules/backup/scheduler';
import { startOutsideMarkIntake } from './modules/artifacts/share/intake';
import { startTriggerSweep } from './modules/board/triggers';
import { startVerdictSweep } from './modules/doorVerdict/sweep';
import { githubApi } from './modules/github/client';
import { startGithubUsageLog } from './modules/github/usageLog';
import { startScheduleSweep } from './modules/scheduler/sweep';
import { stopEditorsOnSignals, sweepEditorScratch } from './modules/editor/editors';
import { startEditorProxy } from './modules/editor/proxy';
import { closeServerConnectionsOnSignals } from './modules/hostAccess/serverConnector';
import { defaultWorkFolderPath } from './modules/hostAccess/workFolder';
import { sweepOrphans } from './modules/hostAccess/sweepOrphans';
import { interruptRunning } from './modules/hostAccess/audit';
import { startMediaListener } from './modules/images/media';
import { checkSelfAddressesConfig } from './modules/hostAccess/addressPolicy';
import { startImageSweep } from './modules/images/store';
import { startCountWorker } from './modules/library/countWorker';
import { startBrowserDriver } from './modules/browserDriver/drives';
import { startProofCleanup } from './modules/artifacts/proof/cleanup';
import { startNoteExpirySweep } from './modules/notes/expiry';
import { failInterruptedClones } from './modules/projects/projects';
import { sweepScratch } from './modules/projects/workspace';
import { restoreHandovers } from './modules/sessions/handover';
import { endChatHolds } from './modules/library/changes';
import { endOpenQuestions } from './modules/sessions/ownerQuestions';
import { failQueuedAtStart } from './modules/sessions/queuedDelivery';
import { flushHeldOnSignals } from './modules/sessions/heldStore';
import { releaseOrphanedHeld, restoreHeld } from './modules/sessions/heldRestore';
import { restorePauses } from './modules/sessions/pause';
import { restoreAllPauses } from './modules/sessions/pauseAll';
import { reconcileRuns } from './modules/sessions/runLog';
import { restoreCutDispatchers, resumeCutSessions } from './modules/sessions/restartResume';
import { startRunWatchCollection } from './modules/ciRunWatch';
import { runWatchDeps } from './modules/sessions/runWatchDelivery';
import { startDetachedCollection } from './modules/sessions/sshJobs';
import { activeKeyring } from './modules/secrets/crypto';
import { startHeavySlots } from './modules/heavyGate/slots';
import { startResourceSampler } from './modules/resourceUsage/sampler';
import { startServicesReconcile } from './modules/services/services';
import { startToolCallCapture } from './modules/usageStats/toolCapture';
import { sweepToolchainStaging } from './modules/toolchains/install';
import { refreshAllShared } from './modules/worktrees/fetch';
import { startWorktreeReconcile } from './modules/worktrees/reconcile';
import { startPublishFeed } from './modules/worktrees/publishFeed';
import { createApp } from './transport/app';

// Before the hub does any work: a missing or malformed SECRETS_ENCRYPTION_KEY stops the hub here, with a
// message naming the variable and never its value (modules/secrets/crypto.ts).
try {
  activeKeyring();
} catch (error) {
  console.error(
    error instanceof Error ? error.message : 'SECRETS_ENCRYPTION_KEY could not be read',
  );
  process.exit(1);
}

// and a malformed HUB_SELF_ADDRESSES stops the hub here, naming the entry: server access's address
// policy (modules/hostAccess/addressPolicy.ts) would otherwise leave the hub's own address open.
// Only the syntax is checked: a listed hostname is looked up at each connect, never at start, so a
// DNS outage cannot keep the hub from starting.
const selfAddresses = checkSelfAddressesConfig();
if (!selfAddresses.ok) {
  console.error(selfAddresses.error.detail);
  process.exit(1);
}

await failInterruptedClones();
// each run's tool calls, written into toolCalls once its row is closed, for the Usage page's Tools
// tab (modules/usageStats/toolCapture.ts); started before the runs below are closed, so the calls of
// a run the restart cut off are captured too
startToolCallCapture();
// Before the hub answers anything: runs a previous process left open are closed as failed
// (modules/sessions/runLog.ts), so no session reads as running when nothing runs it.
const closed = await reconcileRuns();
const heavyLayout = startHeavySlots();
if (heavyLayout.slots.length === 0) {
  console.warn('Too few CPUs for heavy-run core slots: heavy runs are not gated');
}
if (closed > 0) console.warn(`Closed ${closed} run(s) the last hub process left open`);
// and a database backup run the last process left going, which no process is running
// (modules/backup/scheduler.ts)
await closeInterruptedBackup().catch((error: unknown) => {
  console.error('Closing the interrupted database backup run failed', error);
});
// and the questions those runs were waiting on: their calls are gone, so nobody can answer them
// (modules/sessions/ownerQuestions.ts)
const ended = await endOpenQuestions();
if (ended > 0) {
  console.warn(`Closed ${ended} question(s) to the owner the last hub process left open`);
}
const unreadReactions = await failQueuedAtStart();
if (unreadReactions > 0) {
  console.warn(
    `Marked ${unreadReactions} reaction(s) the last hub process never delivered as failed`,
  );
}
// and the SSH access requests waiting only in a chat for the same reason: they move to the Inbox
// (modules/library/changes.ts)
const movedRequests = await endChatHolds();
if (movedRequests > 0) {
  console.warn(`Moved ${movedRequests} SSH access request(s) from a chat to the Inbox`);
}
// and the host commands those runs had going: their processes are gone, so no result will come
// (modules/hostAccess/audit.ts). A detached run's row is left: its result is collected once the app
// is up (startDetachedCollection below). A failure is logged; the rows
// are marked at the next start
const interrupted = await interruptRunning();
if (!interrupted.ok) {
  console.error(
    'Marking the host commands the last hub process left running failed',
    interrupted.error,
  );
} else if (interrupted.value > 0) {
  console.warn(
    `Marked ${interrupted.value} host command(s) the last hub process left running as interrupted`,
  );
}
// and the scratch folders of no-project sessions those runs left behind (modules/projects/workspace.ts)
await sweepScratch();
// and a session paused before the restart stays paused (modules/sessions/pause.ts)
await restorePauses();
await restoreAllPauses();
// and what the paused sessions held stays held, in order (modules/sessions/heldRestore.ts)
const restoredHeld = await restoreHeld();
if (restoredHeld > 0) console.warn(`Restored ${restoredHeld} message(s) held for paused sessions`);
// and the report a cut session owes its dispatcher is owed again (modules/sessions/restartResume.ts)
await restoreCutDispatchers();
// and a session handed over before it reports to its receiver (modules/sessions/handover.ts)
await restoreHandovers();
// and the toolchain installs and removals a stopped hub left half done in the cache's staging
// folder, before the app can take a request that starts an install (modules/toolchains/install.ts).
// A sweep that fails is logged: the next install stages in a fresh folder of its own
await sweepToolchainStaging()
  .then((swept) => {
    if (swept > 0) console.warn(`Removed ${swept} unfinished toolchain install(s) from staging`);
  })
  .catch((error: unknown) => {
    console.error('Sweeping the toolchains staging folder failed', error);
  });
// and the scratch of the editors the last hub process ran, whose processes ended with it
// (modules/editor/editors.ts)
await sweepEditorScratch();
// and the ssh-agents and masters a crashed hub left holding a server's key, with their sockets,
// before any connection (modules/hostAccess/sweepOrphans.ts). A failed sweep is logged: each
// connection gets a folder of its own
await sweepOrphans(defaultWorkFolderPath()).then((swept) => {
  if (!swept.ok) console.error('Sweeping the server-access folder failed', swept.error);
  else if (swept.value.ended > 0) {
    console.warn(`Ended ${swept.value.ended} ssh process(es) the last hub process left running`);
  }
});
// HUB_TRUSTED_PROXY_HOST: the LAN front door whose X-Forwarded-For the rate limits believe
// (transport/clientAddress.ts); compose.yml sets `caddy`
const trustedProxyHost = Bun.env['HUB_TRUSTED_PROXY_HOST'];
const app = await createApp(trustedProxyHost === undefined ? {} : { trustedProxyHost });
await app.listen();
// what is held for a session that is no longer paused is handed over now that runs can start, and
// what is held is stored before the hub stops (modules/sessions/heldRestore.ts, heldStore.ts)
await releaseOrphanedHeld();
flushHeldOnSignals();
// and every session whose run the restart cut, and that no hold stops, starts again with the
// restart's carry-on message, one at a time under the running limits (those that find no place
// start as places free up), in the background so the rest of the start does not wait for them
// (modules/sessions/restartResume.ts)
resumeCutSessions().then(
  ({ started, waiting }) => {
    if (started > 0) console.warn(`Started ${started} session(s) the restart cut off again`);
    if (waiting.length > 0) {
      console.warn(`${waiting.length} more session(s) start as places under the limits free up`);
    }
  },
  (error: unknown) => {
    console.error('Starting the sessions the restart cut off failed', error);
  },
);
// the Editor's proxy, on a port and an origin of its own (modules/editor/proxy.ts), and every editor
// stopped when the hub is told to stop
await startEditorProxy();
stopEditorsOnSignals();
await startBrowserDriver();
// and every server connection (ssh-agent, master) ended with it (modules/hostAccess/serverConnector.ts)
closeServerConnectionsOnSignals();
// and the results of the detached ssh runs the last hub process started, sent to their sessions as
// they end, now and every few seconds (modules/sessions/sshJobs.ts)
startDetachedCollection();
startRunWatchCollection(runWatchDeps);
// the bytes of chat images, a chunk going up and an image coming down, on a listener of their own
// that the client's dev server forwards /api/v1/media to (modules/images/media.ts)
await startMediaListener();
// image uploads never finished, and images no message took, a day after they began, now and hourly
// (modules/images/store.ts)
startImageSweep();
startCountWorker();
// notes past their expiry date archived, at start and every ten minutes (modules/notes/expiry.ts)
startNoteExpirySweep();
// proof recordings (video and screenshot frames): a PR's proof deleted 30 days after the PR closed,
// a proof with no PR 30 days after it was recorded, stray files swept, hourly
// (modules/artifacts/proof/cleanup.ts)
startProofCleanup();
// the daily database backup to the S3-compatible bucket, in production only, a tick every minute
// (modules/backup/scheduler.ts, docs/backup.md)
startBackupScheduler();
startOutsideMarkIntake();
// parked cards whose date has come or whose watched files changed on main (modules/board/triggers.ts)
startTriggerSweep();
// scheduled agent starts: due jobs fired, waiting runs started, finished runs settled into History
// and the Inbox (modules/scheduler/sweep.ts)
startScheduleSweep();
// sessions' git worktrees: finishes removals a restart cut short, removes merged and abandoned
// clean ones, marks the rest needsAttention, and again every few minutes and after each run
// (modules/worktrees/reconcile.ts)
startWorktreeReconcile();
startPublishFeed();
// service instances: adopts the containers the services daemon still runs and starts their idle
// timers; the rest read stopped (modules/services/instances.ts)
startServicesReconcile();
// what each session, project and service container uses of the machine: a reading every 5 s for the
// Usage page's Machine tab, and a history row per series per minute (modules/resourceUsage/sampler.ts)
startResourceSampler();
// the door verdict of every open pull request on GitHub kept current with nobody opening it, at
// start and every 2 minutes (modules/doorVerdict/sweep.ts)
startVerdictSweep();
startGithubUsageLog(githubApi);
// every project's shared folder, the hub's read-only checkout of its default branch, fetched and
// moved to that branch's tip, in the background (modules/worktrees/shared.ts)
refreshAllShared().catch((error: unknown) => {
  console.error('Refreshing the shared folders at start failed', error);
});
