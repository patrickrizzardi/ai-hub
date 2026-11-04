import type { Redactor, RedactionEntry } from '../secrets/redact';
import type { SessionEventBody } from '../../../shared/validation/SessionEvent';
import type { TurnResult } from './execute';
import type { PromptPart } from './platformPrompt';
import { turnProject } from './turnAccess';

/*
 * A turn stopped before its agent was spawned: a Stop while the turn waited for its project's
 * services to start (turnControl.ts `signal`, turnAccess.ts turnServices). The wait ends at once,
 * the leases taken for it are released, and the start goes on for anyone else waiting on it. The
 * turn ends as a cancelled one with no result of the CLI's: turnEnd with cancelled true, nothing
 * spent, and the run recorded as stopped (sessions/runLog.ts endingOf), never as an error.
 */

type Project = Awaited<ReturnType<typeof turnProject>>;

// The project's secrets and services for the turn, or null when the turn's Stop came while they
// were being got.
export const projectOrStopped = async (
  ids: { userId: number; sessionId: string; projectId: number | null },
  user: { redactor: Redactor; entries: ReadonlyArray<RedactionEntry> },
  signal: AbortSignal,
): Promise<Project | null> => {
  try {
    return await turnProject({ ...ids, signal }, user);
  } catch (error) {
    if (signal.aborted) return null;
    throw error;
  }
};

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
    limits: { contextNudgeTokens: number };
  },
): TurnResult => {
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
    // a cancelled turn drops what was sent into it (sessions/turns.ts)
    undelivered: [],
    systemPrompt: system.parts,
    stalled: false,
    contextNudgeTokens: limits.contextNudgeTokens,
    contextNudged: false,
  };
  emit({
    type: 'turnEnd',
    resultUuid: result.resultUuid,
    isError: false,
    cancelled: true,
    terminalReason: null,
    undelivered: [],
    durationMs: 0,
    inputTokens: 0,
    outputTokens: 0,
  });
  return result;
};
