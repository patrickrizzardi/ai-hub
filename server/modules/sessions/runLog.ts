import { Op } from 'sequelize';
import Run from '../../database/models/Run';
import { REPLY_MAX_LENGTH } from '../../../shared/validation/Run';
import type { RunOutcome } from '../../../shared/validation/Run';
import type { TurnEnded } from './turns';

/*
 * The runs table's writes (migration 34): a row when a run starts, closed when it ends, so what a
 * session is doing and how its runs ended survive the hub process.
 *
 * turns.ts opens a row for every run it starts and closes it from the one place every run's end
 * passes through, the settling of the run's `done`. That covers every way a run ends: its result
 * (finished, or failed with an error result), a rejection (a failure, or the stall watchdog's kill),
 * a cancel (the user's or stop_agent's, a cancel held until the first message started, and one that
 * had to kill the process), an interrupt and a stall. `done` settles once, so each row is closed
 * once; the close also only touches a row still open. A run is never recorded for a message sent
 * into a running run, since that starts no run.
 *
 * The writes run in the background and never fail a run: one that fails is logged with the session
 * and run ids and dropped, and the run carries on unrecorded. The close waits for the open, so a
 * run that ends before its row is written is still closed. Each write that lands, the open and the
 * close, is announced to onRunChange listeners, so a session's view is pushed only once the row it
 * reads is true.
 *
 * At start (reconcileRuns, before the hub accepts requests) every row still open is closed as
 * failed: the restart killed the process running it. What is not recovered: the run's work after
 * its last stored transcript entry, and a report a dispatched session owed its dispatcher, which
 * was held in process memory (reports.ts) and is never delivered. The reply a later recovery would
 * hand back is the one stored on each closed run.
 */

export const RESTARTED_MESSAGE = 'The hub restarted while this run was going.';

export interface RunEnding {
  outcome: RunOutcome;
  // why a failed run failed, in words safe to show; null for every other outcome
  error: string | null;
  // the run's closing reply, empty when it wrote none
  reply: string;
}

// How the run ended, as its report and its row both say it.
export const endingOf = (run: TurnEnded): RunEnding => {
  const reply =
    run.result?.blocks.findLast((block) => block.kind === 'answer' && block.text.trim() !== '')
      ?.text ?? '';
  if (run.stalled) return { outcome: 'stalled', error: null, reply };
  if (run.result === null) return { outcome: 'failed', error: run.failure, reply };
  if (run.result.cancelled) {
    return { outcome: run.interrupted ? 'interrupted' : 'stopped', error: null, reply };
  }
  if (run.result.isError) {
    return {
      outcome: 'failed',
      error: `the run ended with an error (${run.result.terminalReason ?? 'no reason given'})`,
      reply,
    };
  }
  return { outcome: 'finished', error: null, reply };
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

export interface RunRecord {
  // closes the run's row with how it ended; called once, when the run has ended
  close: (ended: TurnEnded) => void;
}

const logged =
  ({ sessionId, runId }: RunStart, what: string) =>
  (error: unknown): void => {
    console.error(`Session ${sessionId}: ${what} run ${runId} failed`, error);
  };

export const openRun = (start: RunStart): RunRecord => {
  const opened = Run.create({ ...start, startedAt: new Date() }).then(
    () => {
      runChanged(start);
      return true;
    },
    (error: unknown) => {
      logged(start, 'recording')(error);
      return false;
    },
  );
  return {
    close: (ended) => {
      const endedAt = new Date();
      const { outcome, error, reply } = endingOf(ended);
      opened
        .then(async (written) => {
          if (!written) return;
          await Run.update(
            { endedAt, outcome, error, ...bounded(reply) },
            { where: { runId: start.runId, endedAt: { [Op.is]: null } } },
          );
          runChanged(start);
        })
        .catch(logged(start, 'closing'));
    },
  };
};

// Closes every run left open by a hub that stopped mid-run (see the header); how many it closed.
export const reconcileRuns = async (): Promise<number> => {
  const [closed] = await Run.update(
    { endedAt: new Date(), outcome: 'failed', error: RESTARTED_MESSAGE, reply: '' },
    { where: { endedAt: { [Op.is]: null } } },
  );
  return closed;
};
