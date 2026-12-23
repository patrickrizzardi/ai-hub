import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onRunScratchEnd } from '../claude/runScratch';
import { claimSetupForDrive } from '../proofSetup';
import { Drive } from './drive';
import type { DriveOutcome, DriveOwner, PullRequestOfDrive } from './drive';
import { abandonOpenDrives, finishDrive, insertOpenDrive, setDrivePullRequest } from './driveLog';
import type { DriveKind } from './driveLog';
import { browserEnvironment } from './kit';
import { IDLE_END_MS, MAX_DRIVE_MS, MAX_DRIVES_HUB_WIDE } from './limits';
import { allowedHostsOfProject } from './allowedHosts';
import { dialOfSession } from './reach';
import { driveOk, driveRefused, messageOf } from './result';
import type { DriveResult } from './result';

const SCRATCH_ROOT = join(tmpdir(), 'browser-drives');

interface Entry {
  drive: Drive;
  idleTimer: ReturnType<typeof setTimeout>;
  maxTimer: ReturnType<typeof setTimeout>;
}

export interface DriveStarted {
  drive: Drive;
  opened: boolean;
  note: string | null;
}

export interface PullRequestGiven {
  prNumber?: number | undefined;
  prHeadSha?: string | undefined;
}

const live = new Map<string, Entry>();
const starting = new Map<string, Promise<DriveResult<Entry>>>();
const endedNotes = new Map<string, string>();
const endedWhileStarting = new Map<string, string>();

const describeEnd = (reason: string, outcome: DriveOutcome): string =>
  `Your earlier drive ended (${reason}). ${
    outcome.artifactId === null
      ? `Its recording was not stored: ${outcome.problem ?? outcome.endReason}.`
      : `Its recording is artifact ${outcome.artifactId}${outcome.problem === null ? '' : `, but ${outcome.problem}`}.`
  }`;

const forget = (sessionId: string, entry: Entry): void => {
  clearTimeout(entry.idleTimer);
  clearTimeout(entry.maxTimer);
  if (live.get(sessionId) === entry) live.delete(sessionId);
};

export const endSessionDrive = async (
  sessionId: string,
  reason: string,
  own = false,
  keep: 'store' | 'discard' = 'store',
): Promise<DriveOutcome | null> => {
  const entry = live.get(sessionId);
  if (entry === undefined) {
    if (!own && starting.has(sessionId)) endedWhileStarting.set(sessionId, reason);
    return null;
  }
  forget(sessionId, entry);
  const outcome = await entry.drive.end(reason, keep);
  if (!own) endedNotes.set(sessionId, describeEnd(reason, outcome));
  return outcome;
};

const endLater = (sessionId: string, reason: string): void => {
  endSessionDrive(sessionId, reason).catch((error: unknown) => {
    console.error(`Ending the browser drive of session ${sessionId} (${reason}) failed`, error);
  });
};

const armIdle = (sessionId: string): ReturnType<typeof setTimeout> => {
  const timer = setTimeout(() => {
    endLater(sessionId, 'idle');
  }, IDLE_END_MS);
  timer.unref();
  return timer;
};

const launch = async (
  owner: DriveOwner,
  pullRequest: PullRequestOfDrive,
  kind: DriveKind,
): Promise<DriveResult<Entry>> => {
  const environment = await browserEnvironment();
  if (!environment.ok) return environment;
  const driveId = await insertOpenDrive({ ...owner, ...pullRequest, kind });
  const opened = await Drive.open({
    driveId,
    owner,
    pullRequest,
    dial: dialOfSession(owner.sessionId),
    allowedHosts: async () => allowedHostsOfProject(owner.projectId),
    environment: environment.value,
    scratchRoot: SCRATCH_ROOT,
    onGone: (reason) => {
      endLater(owner.sessionId, reason);
    },
  });
  if (!opened.ok) {
    await finishDrive(driveId, { status: 'failed', endReason: 'launchFailed', artifactId: null });
    return opened;
  }
  await claimSetupForDrive(owner.sessionId, driveId).catch((error: unknown) => {
    console.error(`Drive ${driveId}: recording its proof setup phases failed`, error);
  });
  const maxTimer = setTimeout(() => {
    endLater(owner.sessionId, 'maxDuration');
  }, MAX_DRIVE_MS);
  maxTimer.unref();
  return driveOk({
    drive: opened.value,
    idleTimer: armIdle(owner.sessionId),
    maxTimer,
  });
};

const checkPullRequest = (
  owner: DriveOwner,
  given: PullRequestGiven,
): DriveResult<PullRequestOfDrive> => {
  if (given.prNumber !== undefined && owner.projectId === null) {
    return driveRefused(
      "A pull request is recorded against the session's project, and this session has none",
    );
  }
  return driveOk({ prNumber: given.prNumber ?? null, prHeadSha: given.prHeadSha ?? null });
};

export const driveOfSession = async (
  owner: DriveOwner,
  kind: DriveKind,
  given: PullRequestGiven = {},
): Promise<DriveResult<DriveStarted>> => {
  const { sessionId } = owner;
  const pullRequest = checkPullRequest(owner, given);
  if (!pullRequest.ok) return pullRequest;
  const hasGiven = given.prNumber !== undefined || given.prHeadSha !== undefined;
  const existing = live.get(sessionId);
  if (existing !== undefined && !existing.drive.isEnding()) {
    const current = existing.drive.pullRequestOfDrive();
    if (hasGiven) {
      const sameAsCurrent =
        current.prNumber === (given.prNumber ?? null) &&
        current.prHeadSha === (given.prHeadSha ?? null);
      if (!sameAsCurrent) {
        if (current.prNumber !== null || current.prHeadSha !== null) {
          return driveRefused(
            'This drive already has its pull request. End it with browser_end_drive and start another to record a different one.',
          );
        }
        existing.drive.setPullRequest(pullRequest.value);
        await setDrivePullRequest(existing.drive.id, pullRequest.value);
      }
    }
    clearTimeout(existing.idleTimer);
    existing.idleTimer = armIdle(sessionId);
    return driveOk({ drive: existing.drive, opened: false, note: takeNote(sessionId) });
  }
  const pending = starting.get(sessionId);
  if (pending !== undefined) {
    const entry = await pending;
    return entry.ok ? driveOk({ drive: entry.value.drive, opened: false, note: null }) : entry;
  }
  if (live.size + starting.size >= MAX_DRIVES_HUB_WIDE) {
    return driveRefused(
      `The hub runs at most ${MAX_DRIVES_HUB_WIDE} browser drives at once and all are in use. Try again in a few minutes.`,
    );
  }
  const note = takeNote(sessionId);
  const opening = launch(owner, pullRequest.value, kind).catch(
    (error: unknown): DriveResult<Entry> =>
      driveRefused(`The drive could not be started: ${messageOf(error)}`),
  );
  starting.set(sessionId, opening);
  const entry = await opening.finally(() => starting.delete(sessionId));
  const endedEarly = endedWhileStarting.get(sessionId);
  endedWhileStarting.delete(sessionId);
  if (!entry.ok) return entry;
  live.set(sessionId, entry.value);
  if (endedEarly !== undefined) endLater(sessionId, endedEarly);
  return driveOk({ drive: entry.value.drive, opened: true, note });
};

const takeNote = (sessionId: string): string | null => {
  const note = endedNotes.get(sessionId) ?? null;
  endedNotes.delete(sessionId);
  return note;
};

export const endAllDrives = async (reason: string): Promise<void> => {
  await Promise.all([...live.keys()].map(async (sessionId) => endSessionDrive(sessionId, reason)));
};

export const openDriveCount = (): number => live.size;

export const followRunEnds = (): void => {
  onRunScratchEnd((sessionId) => {
    endLater(sessionId, 'runEnded');
  });
};

export const startBrowserDriver = async (): Promise<void> => {
  const abandoned = await abandonOpenDrives();
  if (abandoned > 0) console.warn(`Marked ${abandoned} browser drive(s) the last hub left open`);
  await rm(SCRATCH_ROOT, { recursive: true, force: true });
  followRunEnds();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const handler = (): void => {
      endAllDrives('hubStopping')
        .finally(() => {
          process.off(signal, handler);
          if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
        })
        .catch((error: unknown) => {
          console.error('Ending the browser drives at shutdown failed', error);
        });
    };
    process.on(signal, handler);
  }
};
