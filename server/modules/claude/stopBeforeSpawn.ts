import type { Redactor, RedactionEntry } from '../secrets/redact';
import { prepareProjectCache } from '../sandbox/projectCache';
import type { ProjectCacheLaunch } from '../sandbox/projectCache';
import { NO_TOOLCHAINS, prepareLaunchToolchains } from '../toolchains/launch';
import type { LaunchToolchains } from '../toolchains/launch';
import type { SessionEventBody } from '../../../shared/validation/SessionEvent';
import { firstContextNudgeTokens } from './contextNudgeLevels';
import type { TurnResult } from './execute';
import type { Message } from './turnInput';
import type { PromptPart } from './platformPrompt';
import { turnProject } from './turnAccess';
import type { TurnControl } from './turnControl';

/*
 * A turn stopped before its agent was spawned: a Stop while the turn waited for its project's
 * services to start (turnControl.ts `signal`, turnAccess.ts turnServices) or its toolchains to
 * install (toolchains/launch.ts), or one that came during the turn's last waits before the spawn.
 * The wait ends at once, the leases and holds taken for it are released, and the start or install
 * goes on for anyone else waiting on it. The turn ends as a cancelled one
 * with no result of the CLI's: turnEnd with cancelled true, nothing spent, and the run recorded as
 * stopped (sessions/runLog.ts endingOf), never as an error.
 *
 * Nothing reached the agent, so nothing of the turn is lost with it: its first message comes back
 * as `unopened` (with the ids of the earlier messages it carries) and every send() made while it
 * waited as `undelivered`, in the order they were sent, for the caller to treat as any stopped
 * turn's leftovers (sessions/turns.ts: a plain Stop drops them and their senders, an interrupt
 * carries them into the next turn, sessions/startInterrupted.ts).
 */

type Project = Awaited<ReturnType<typeof turnProject>> & {
  toolchains: LaunchToolchains;
  projectCache: ProjectCacheLaunch | null;
};

/*
 * The project's secrets, services and toolchains for the turn, or null when the turn's Stop came
 * while they were being got, or before they were handed back (their leases and holds are released
 * here then, and the services' leases also when the toolchains fail). The toolchains come after the
 * services: holds first, then the installs, waited for up to their cap (toolchains/launch.ts).
 * `writable` is false for a launch whose folder is mounted read-only, which gets no project cache.
 */
export const projectOrStopped = async (
  ids: { userId: number; sessionId: string; projectId: number | null; writable: boolean },
  user: { redactor: Redactor; entries: ReadonlyArray<RedactionEntry> },
  signal: AbortSignal,
): Promise<Project | null> => {
  let project: Awaited<ReturnType<typeof turnProject>> | null = null;
  let toolchains: LaunchToolchains = NO_TOOLCHAINS;
  let projectCache: ProjectCacheLaunch | null = null;
  try {
    project = await turnProject({ ...ids, signal }, user);
    // a Stop during the services' start holds and installs nothing
    toolchains = signal.aborted ? NO_TOOLCHAINS : await prepareLaunchToolchains({ ...ids, signal });
    projectCache = signal.aborted ? null : await prepareProjectCache(ids);
    if (!signal.aborted) return { ...project, toolchains, projectCache };
    project.services.release();
    toolchains.release();
    await projectCache?.release();
    return null;
  } catch (error) {
    project?.services.release();
    toolchains.release();
    await projectCache?.release();
    if (signal.aborted) return null;
    throw error;
  }
};

// What a turn stopped before its spawn holds that the agent never received.
export interface Unspent {
  control: TurnControl;
  // the send() messages pushed while it waited, id to text; emptied here
  pending: Map<string, Message>;
  opening: NonNullable<TurnResult['unopened']>;
}

// The result of a turn stopped before its spawn, after its turnEnd has gone out.
export const stoppedBeforeSpawn = (
  emit: (event: SessionEventBody) => void,
  {
    max,
    system,
    limits,
  }: {
    max: number;
    system: { parts: Array<PromptPart> };
    limits: { contextNudgeLevels: ReadonlyArray<number> };
  },
  { control, pending, opening }: Unspent,
): TurnResult => {
  // finished and its pending taken with no await between, so a send() that races gets null
  control.finish();
  const undelivered = [...pending].map(([id, text]) => ({ id, text }));
  pending.clear();
  const result: TurnResult = {
    blocks: [],
    resultUuid: crypto.randomUUID(),
    isError: false,
    failure: null,
    cancelled: true,
    terminalReason: null,
    turnUsd: 0,
    totalUsd: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    durationMs: 0,
    contextUsed: null,
    contextMax: max,
    unopened: opening,
    undelivered,
    systemPrompt: system.parts,
    stalled: false,
    contextNudgeTokens: firstContextNudgeTokens(limits.contextNudgeLevels),
    contextNudged: false,
  };
  emit({
    type: 'turnEnd',
    resultUuid: result.resultUuid,
    isError: false,
    cancelled: true,
    terminalReason: null,
    undelivered: undelivered.map(({ id }) => id),
    durationMs: 0,
    inputTokens: 0,
    outputTokens: 0,
  });
  return result;
};
