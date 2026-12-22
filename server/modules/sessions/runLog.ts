import { Op } from 'sequelize';
import Run from '../../database/models/Run';
import { REPLY_MAX_LENGTH } from '../../../shared/validation/Run';
import type { RunErrorKind, RunOutcome } from '../../../shared/validation/Run';
import { UNKNOWN_FAILURE } from '../claude/runError';
import type { TurnEnded } from './turns';

/*
 * The runs table's writes (migration 34): a row when a run starts, closed when it ends, so what a
 * session is doing and how its runs ended survive the hub process.
 *
 * turns.ts opens a row for every run it starts and closes it from the one place every run's end
 * passes through, the settling of the run's `done`. That covers every way a run ends: its result
 * (finished, or failed with an error result), a rejection (a failure, or the stall watchdog's kill),
 * a cancel (the user's or kill_agent's, a cancel held until the first message started, and one that
 * had to kill the process), an interrupt and a stall. `done` settles once, so each row is closed
 * once; the close also only touches a row still open. A run is never recorded for a message sent
 * into a running run, since that starts no run.
 *
 * The writes run in the background and never fail a run: an open that fails is logged with the
 * session and run ids and dropped, and the run carries on unrecorded. A close that fails is logged
 * and tried again, one second later and then at twice the wait up to thirty seconds, until it lands;
 * the run stays unclosed here meanwhile, as its row is still open. The close waits for the open, so a
 * run that ends before its row is written is still closed. Each write that lands, the open and the
 * close, is announced to onRunChange listeners, so a session's view is pushed only once the row it
 * reads is true.
 *
 * A run is also kept here, in process memory, from the moment it is opened until its close has
 * landed or failed (hasUnclosedRun), which outlasts the turn's life in turns.ts by the time the
 * close takes. That is what lets a session's view be one reading (runState.ts): it says running
 * until the run's row has been closed, never idle beside the previous run's outcome in between; and
 * a view waits for the opens still being written (opensLanded) before it reads the rows, so a run
 * it says is going is counted. A run whose open failed has no row for the view to read
 * (hasUnrecordedRun).
 *
 * A failed run stores why: `error`, the classifier's short reason (claude/runError.ts), and
 * `errorKind`, its class. A stalled run stores the kind stall and no reason, since the outcome says
 * it. The real error is in the hub's log (claude/execute.ts), never on the row.
 *
 * At start (reconcileRuns, before the hub accepts requests) every row still open is closed as
 * failed with the kind restart: the restart killed the process running it. Each is announced to the
 * onRunClosed listeners as any run's close is, so its tool calls are captured. What is not recovered:
 * the run's work after its last stored transcript entry, and a report a dispatched session owed
 * its dispatcher, which was held in process memory (reports.ts): the cut run's own is never
 * delivered, and restartResume.ts sets the dispatcher again for the run that follows. The reply a later recovery would
 * hand back is the one stored on each closed run. The sessions whose runs it closed are kept
 * (restartCutSessions), so heldRestore.ts can queue a carry-on message for the ones that are held and restartResume.ts can
 * start the ones that are not. Only rows still open at start count as cut: every way a run ends
 * closes its row (above), so a run that ended before the restart is never started again.
 */

export const RESTARTED_MESSAGE = 'The hub restarted while this run was going.';

export interface RunEnding {
  outcome: RunOutcome;
  // why a failed run failed, in words safe to show; null for every other outcome
  error: string | null;
  // the class of failure: set on a failed run and on a stalled one, null for every other outcome
  errorKind: RunErrorKind | null;
  // the run's closing reply, empty when it wrote none
  reply: string;
}

/*
 * What one run answered, oldest first: its last answer block, then the answer of each late turn the
 * CLI ran after its result (a message pushed as it ended, claude/execute.ts readStream), skipping
 * empty ones. O(blocks).
 */
export const repliesOf = (run: TurnEnded): Array<string> => {
  const blocks = (run.result?.blocks ?? []).filter(
    (block) => block.kind === 'answer' && block.text.trim() !== '',
  );
  const own = blocks.findLast((block) => block.drained !== true);
  return [
    ...(own === undefined ? [] : [own.text]),
    ...blocks.filter((b) => b.drained === true).map((b) => b.text),
  ];
};

/*
 * One reply as the report and the row carry it. A single reply is itself, as it always was; several
 * (a run that answered a late message too, or several runs before one settle) are each labelled
 * `Reply i of n:` so none is taken for the whole answer.
 */
export const joinReplies = (replies: ReadonlyArray<string>): string =>
  replies.length <= 1
    ? (replies[0] ?? '')
    : replies
        .map((reply, i) => `Reply ${i + 1} of ${replies.length}:\n${reply.trim()}`)
        .join('\n\n');

// How the run ended, as its report and its row both say it.
export const endingOf = (run: TurnEnded): RunEnding => {
  const reply = joinReplies(repliesOf(run));
  if (run.stalled) return { outcome: 'stalled', error: null, errorKind: 'stall', reply };
  if (run.result === null) {
    const { kind, detail } = run.failure ?? UNKNOWN_FAILURE;
    return { outcome: 'failed', error: detail, errorKind: kind, reply };
  }
  if (run.result.cancelled) {
    const outcome = run.interrupted ? 'interrupted' : 'stopped';
    return { outcome, error: null, errorKind: null, reply };
  }
  if (run.result.isError) {
    const { kind, detail } = run.result.failure ?? UNKNOWN_FAILURE;
    return { outcome: 'failed', error: detail, errorKind: kind, reply };
  }
  return { outcome: 'finished', error: null, errorKind: null, reply };
};

// The reply cut to the column's length in whole characters, and whether it was cut.
const bounded = (reply: string): { reply: string; replyTruncated: boolean } => {
  const characters = Array.from(reply);
  return characters.length <= REPLY_MAX_LENGTH
    ? { reply, replyTruncated: false }
    : { reply: characters.slice(0, REPLY_MAX_LENGTH).join(''), replyTruncated: true };
};

// Told after a run's row has been written, opened or closed, so what a listener reads from the runs
// table is already true. The one listener is the session views' push (sessions.ts watchSessions).
type RunChangeListener = (userId: number, sessionId: string) => void;

const changeListeners = new Set<RunChangeListener>();

export const onRunChange = (listener: RunChangeListener): void => {
  changeListeners.add(listener);
};

const runChanged = ({ userId, sessionId }: RunStart): void => {
  for (const listener of changeListeners) {
    try {
      listener(userId, sessionId);
    } catch (error) {
      console.error('A run-change listener failed', error);
    }
  }
};

export interface RunStart {
  runId: string;
  sessionId: string;
  userId: number;
}

export interface ClosedRun extends RunStart {
  startedAt: Date;
  outcome: RunOutcome;
}

const CLOSE_RETRY_FIRST_MS = 1000;
const CLOSE_RETRY_MAX_MS = 30_000;

const closesRunning = new Set<Promise<void>>();

export const runClosesInFlight = (): Array<Promise<void>> => [...closesRunning];

// Told once a run's row has been closed, with when the run started. The one listener captures the
// run's tool calls (usageStats/toolCapture.ts startToolCallCapture). A listener that throws is
// logged and never touches the run.
type RunClosedListener = (run: ClosedRun) => void | Promise<void>;

const closedListeners = new Set<RunClosedListener>();

export const onRunClosed = (listener: RunClosedListener): void => {
  closedListeners.add(listener);
};

const runClosed = (run: ClosedRun): void => {
  for (const listener of closedListeners) {
    const listening: Promise<void> = (async () => {
      try {
        await listener(run);
      } catch (error) {
        console.error('A run-closed listener failed', error);
      }
    })().finally(() => closesRunning.delete(listening));
    closesRunning.add(listening);
  }
};

export interface RunRecord {
  // closes the run's row with how it ended; called once, when the run has ended
  close: (ended: TurnEnded) => void;
}

// A run not yet closed on record: its open, settling once the write has landed or failed (true when
// it landed), and whether that write failed, which leaves the run on no row at all.
interface UnclosedRun {
  opened: Promise<boolean>;
  unrecorded: () => boolean;
}

// Per session, the runs from openRun until their close has landed or failed.
const unclosed = new Map<string, Set<UnclosedRun>>();

// Whether a run of the session is open here: begun, and its close not yet landed or failed.
export const hasUnclosedRun = (sessionId: string): boolean => unclosed.has(sessionId);

export const unclosedSessionIds = (): Array<string> => [...unclosed.keys()];

// Whether one of the session's unclosed runs has no row, its open having failed: nothing on record
// can say such a run has ended.
export const hasUnrecordedRun = (sessionId: string): boolean =>
  [...(unclosed.get(sessionId) ?? [])].some((run) => run.unrecorded());

// Settles once the row of every run of these sessions still being opened has been written (or has
// failed), so a read of the rows after it counts each run it has just heard of.
export const opensLanded = async (sessionIds: Array<string>): Promise<void> => {
  const opens: Array<Promise<boolean>> = [];
  for (const sessionId of sessionIds) {
    for (const run of unclosed.get(sessionId) ?? []) opens.push(run.opened);
  }
  await Promise.all(opens);
};

const logged =
  ({ sessionId, runId }: RunStart, what: string) =>
  (error: unknown): void => {
    console.error(`Session ${sessionId}: ${what} run ${runId} failed`, error);
  };

export const openRun = (start: RunStart): RunRecord => {
  let failed = false;
  const startedAt = new Date();
  const opened = Run.create({ ...start, startedAt }).then(
    () => {
      runChanged(start);
      return true;
    },
    (error: unknown) => {
      failed = true;
      logged(start, 'recording')(error);
      return false;
    },
  );
  const run: UnclosedRun = { opened, unrecorded: () => failed };
  const runs = unclosed.get(start.sessionId) ?? new Set<UnclosedRun>();
  runs.add(run);
  unclosed.set(start.sessionId, runs);
  const closed = (): void => {
    runs.delete(run);
    if (runs.size === 0 && unclosed.get(start.sessionId) === runs) unclosed.delete(start.sessionId);
  };
  const writeClose = async (change: Record<string, unknown>): Promise<void> => {
    await Run.update(change, { where: { runId: start.runId, endedAt: { [Op.is]: null } } });
  };
  // forgotten after the write and before the announcement, so the view it pushes reads idle with
  // the outcome
  const announceClosed = (ending: Pick<ClosedRun, 'outcome'>): void => {
    closed();
    runChanged(start);
    runClosed({ ...start, startedAt, ...ending });
  };
  const retryClose = async (
    change: Record<string, unknown>,
    ending: Pick<ClosedRun, 'outcome'>,
  ): Promise<void> => {
    for (
      let delayMs = CLOSE_RETRY_FIRST_MS;
      ;
      delayMs = Math.min(delayMs * 2, CLOSE_RETRY_MAX_MS)
    ) {
      await Bun.sleep(delayMs);
      try {
        await writeClose(change);
        break;
      } catch (failure) {
        logged(start, 'closing again')(failure);
      }
    }
    announceClosed(ending);
  };
  const finish = async (
    change: Record<string, unknown>,
    ending: Pick<ClosedRun, 'outcome'>,
  ): Promise<void> => {
    if (!(await opened)) {
      closed();
      return;
    }
    try {
      await writeClose(change);
    } catch (failure) {
      logged(start, 'closing')(failure);
      retryClose(change, ending).catch(logged(start, 'closing again'));
      return;
    }
    announceClosed(ending);
  };
  return {
    close: (ended) => {
      const endedAt = new Date();
      const { outcome, error, errorKind, reply } = endingOf(ended);
      const finishing: Promise<void> = finish(
        { endedAt, outcome, error, errorKind, ...bounded(reply) },
        { outcome },
      )
        .catch(logged(start, 'closing'))
        .finally(() => closesRunning.delete(finishing));
      closesRunning.add(finishing);
    },
  };
};

/*
 * Closes every run left open by a hub that stopped mid-run (see the header); how many it closed.
 * Each closed run is announced to the onRunClosed listeners like any run's end, so the calls it made
 * before the restart are captured; the listeners have to be registered before this runs.
 */
// The sessions (with their users) whose open runs the last reconcileRuns closed.
const cutByRestart = new Map<string, number>();

export const restartCutSessions = (): ReadonlyMap<string, number> => cutByRestart;

export const reconcileRuns = async (): Promise<number> => {
  cutByRestart.clear();
  const [closed, runs] = await Run.update(
    {
      endedAt: new Date(),
      outcome: 'failed',
      error: RESTARTED_MESSAGE,
      errorKind: 'restart',
      reply: '',
    },
    { where: { endedAt: { [Op.is]: null } }, returning: true },
  );
  for (const run of runs) {
    cutByRestart.set(run.sessionId, Number(run.userId));
    runClosed({
      runId: run.runId,
      sessionId: run.sessionId,
      userId: Number(run.userId),
      startedAt: run.startedAt,
      outcome: 'failed',
    });
  }
  return closed;
};
