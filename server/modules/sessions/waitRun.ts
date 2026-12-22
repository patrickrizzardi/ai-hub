import type { AskedQuestion, HubCaller, WaitEntry } from '../claude/tools/contract';
import { holdSignal } from './holdSignal';
import { awaitTakeBack } from './inbox';
import type { TakeBackWaiter } from './inbox';
import { markDelivered, questionsFor, untilAsked } from './questions';
import type { Question } from './questions';
import { awaitReport, observeReport, takeOwedReport } from './reports';
import type { ReportWaiter } from './reports';
import { markSessionWaiting } from './sessions';
import { timeOrAbort } from './timeOrAbort';
import { busyFor, isBusy } from './turns';
import { holderOf, stalledSignal } from './waitStalled';

/*
 * The body of wait_for_agents once its targets are resolved (hubOps.ts createWait): waits for the
 * reports of the sessions given, taking each one's report as its own, and ends early on a question
 * to the caller, a hold on the caller (holdWake.ts) or when nothing it still waits on can report
 * (waitStalled.ts). Kept apart from hubOps.ts, which resolves who the caller may wait on.
 */

// What a wait is asked to do: the sessions (`observed` ones are seen, not taken), whether all or any
// one ends it, the caller's cancel and the hub's limit.
interface WaitRun {
  ids: Array<string>;
  observed: Set<string>;
  until: 'all' | 'any';
  signal: AbortSignal | undefined;
  waitMs: number;
}
// The entry of a session that runs nothing: idle, marked with its holder when a hold stands on it (a
// held session's run ends at its tool call, so it is idle while it owes its result).
const idleEntry = (
  sessionId: string,
  holder: 'owner' | 'lead' | null,
  below: boolean,
): WaitEntry => ({
  sessionId,
  state: 'idle',
  ...(below ? { below: true as const } : {}),
  ...(holder === null ? {} : { held: holder }),
});

// The entry of a session the wait is on that gave no report: still running (held, when a hold stands
// on it, and by whom), or no longer running (killed, or its result went elsewhere).
const unreported = (sessionId: string, userId: number, below: boolean): WaitEntry => {
  const holder = holderOf(sessionId, userId);
  if (!isBusy(sessionId)) return idleEntry(sessionId, holder, below);
  return {
    sessionId,
    state: 'running',
    runMs: busyFor(sessionId) ?? 0,
    ...(holder === null ? {} : { held: holder }),
  };
};

export const askedOf = ({ id, askerId, askerName, text }: Question): AskedQuestion => ({
  questionId: id,
  sessionId: askerId,
  agentName: askerName,
  text,
});

// What a wait holds for each session it waits on: its report waiter, and the owner taking it back
// (handover.ts), which ends the wait on it as a report would.
type Pending = Map<string, { waiter: ReportWaiter; back: TakeBackWaiter | null }>;

// Registers the waiters synchronously after the busy check, so no settle slips between; a session not
// busy is idle at once.
const register = (
  ids: Array<string>,
  observed: Set<string>,
  userId: number,
): { entries: Map<string, WaitEntry>; pending: Pending } => {
  const entries = new Map<string, WaitEntry>();
  const pending: Pending = new Map();
  for (const id of ids) {
    if (!isBusy(id)) {
      // a report whose wake-up send failed is owed to the dispatcher's wait (reports.ts), never to
      // a session that only observes
      const owed = observed.has(id) ? null : takeOwedReport(id);
      entries.set(
        id,
        owed === null
          ? idleEntry(id, holderOf(id, userId), observed.has(id))
          : { sessionId: id, state: 'finished', report: owed },
      );
    } else if (observed.has(id)) pending.set(id, { waiter: observeReport(id), back: null });
    else {
      const waiter = awaitReport(id);
      pending.set(id, { waiter, back: awaitTakeBack(id, () => waiter.taken() !== null) });
    }
  }
  return { entries, pending };
};

// The sessions whose report (or take-back) this wait has not been given yet.
const outstandingOf = (pending: Pending): Array<string> =>
  [...pending]
    .filter(([, { waiter, back }]) => waiter.taken() === null && (back?.taken() ?? null) === null)
    .map(([id]) => id);

// Gives up the waiters: a report or take-back already handed over is this wait's, the rest go on to
// their dispatcher. Sets each session's entry.
const settle = (
  pending: Pending,
  entries: Map<string, WaitEntry>,
  { userId, observed }: { userId: number; observed: Set<string> },
): void => {
  for (const [id, { waiter, back }] of pending) {
    back?.stop();
    const report = waiter.taken() ?? back?.taken() ?? null;
    if (waiter.taken() === null) waiter.cancel();
    entries.set(
      id,
      report === null
        ? unreported(id, userId, observed.has(id))
        : { sessionId: id, state: 'finished', report },
    );
  }
};

export const runWait = async (
  caller: HubCaller,
  { ids, observed, until, signal, waitMs }: WaitRun,
): Promise<Array<WaitEntry>> => {
  const { entries, pending } = register(ids, observed, caller.userId);
  const enough = new AbortController();
  const reports = [...pending.values()].map(async ({ waiter, back }) =>
    back === null ? waiter.report : Promise.race([waiter.report, back.report]),
  );
  (until === 'any' ? Promise.race(reports) : Promise.all(reports)).then(
    () => {
      enough.abort();
    },
    () => undefined,
  );
  // a question to the caller ends the wait at once, whether open already or asked meanwhile
  const listening = untilAsked(caller.sessionId);
  listening.asked.then(
    () => {
      enough.abort();
    },
    () => undefined,
  );
  // a hold on the caller ends the wait, at once when one stands already (holdWake.ts): the agents
  // it waits on may be held by the same hold and never report
  const held = holdSignal(caller.sessionId, caller.userId);
  // so does the moment nothing it still waits on can report (held, killed or idle: waitStalled.ts);
  // checked again as each report is handed over, which the changes of the sessions do not tell
  const stalled = stalledSignal(caller.userId, [...pending.keys()], () => outstandingOf(pending));
  const rechecked = (): void => {
    stalled.recheck();
  };
  for (const { waiter, back } of pending.values()) {
    waiter.report.then(rechecked, () => undefined);
    back?.report.then(rechecked, () => undefined);
  }
  // the caller's run is blocked while it waits, which its session view shows (runState.ts)
  const resume =
    pending.size > 0 ? markSessionWaiting(caller.userId, caller.sessionId, 'agents') : null;
  try {
    if (resume !== null) {
      await timeOrAbort(waitMs, enough.signal, signal, held.signal, stalled.signal);
    }
  } finally {
    // withdrawn on every way out, so no listener stays in the registry (holdWake.ts)
    held.stop();
    stalled.stop();
    resume?.();
  }
  // from here to the return nothing awaits, so a question asked after stop() is not heard by this
  // wait and goes out as a hub message instead (createAsk)
  listening.stop();
  const asked = questionsFor(caller.sessionId);
  if (signal?.aborted !== true) for (const question of asked) markDelivered(question.id);
  settle(pending, entries, { userId: caller.userId, observed });
  const listed = ids.flatMap((id) => {
    const entry = entries.get(id);
    return entry === undefined ? [] : [entry];
  });
  // the end is early only when a session it waited on gave no result
  const early = [...pending.keys()].some((id) => entries.get(id)?.state !== 'finished');
  const ending: Array<WaitEntry> = [];
  if (held.signal.aborted && early) ending.push({ state: 'heldEarly' });
  else if (stalled.signal.aborted && early) ending.push({ state: 'nothingRunning' });
  // every session was idle from the start and some are held: tell the lead not to wait on them again
  else if (pending.size === 0 && listed.some((entry) => entry.state === 'idle' && entry.held)) {
    ending.push({ state: 'nothingRunning' });
  }
  return [
    ...asked.map((question): WaitEntry => ({ state: 'question', ...askedOf(question) })),
    ...listed,
    ...ending,
  ];
};
