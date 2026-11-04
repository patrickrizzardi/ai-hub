import { Op } from 'sequelize';
import CheckRun from '../../database/models/CheckRun';
import type { RunCheck } from '../../database/models/CheckRun';
import Session from '../../database/models/Session';
import type Task from '../../database/models/Task';
import TaskCheck from '../../database/models/TaskCheck';
import TaskEvent from '../../database/models/TaskEvent';
import { renderChecks } from '../../../shared/validation/Checks';
import type { CheckResult, TaskCheckInput } from '../../../shared/validation/Checks';
import { hubSettings } from '../settings/hubSettings';
import { BoardError } from './errors';
import { isLead } from './permission';
import type { MoveActor } from './permission';
import {
  applySideEffects,
  inBoardTransaction,
  INTO_BLOCKED,
  lockTask,
  setStatus,
  taskConflict,
  writeNote,
} from './write';
import type { Write } from './write';

/*
 * A card's acceptance checks and the gate they put on done (.claude/plans/board-contract.md,
 * "Acceptance checks"). The checks are the card's taskChecks rows (migration 66): command checks the
 * hub runs (checks/run.ts) and human looks the owner approves. The worker never writes them.
 *
 * Who sets them: a plan's commit (planning/rapid.ts, setPlannedChecks), then only a lead of the
 * card's assignee (an agent whose delegate reach covers it, permission.ts isLead) through
 * update_task, or the owner over REST (assertMayGate). The same holds for highRisk. Once a card has
 * checks its exitTest is the hub's rendering of them (renderChecks), which nobody edits directly.
 * Each change is a history line (write.ts writeNote).
 *
 * The gate: an agent's move to done of a card with checks, from any status and by anyone (assignee,
 * lead or grant holder), does not reach done. It moves the card to needsReview with the note
 * CHECKS_RUNNING (a card already there gets the note as a history line, not a move) and starts a run
 * (startRun): a checkRuns row recording the card's project and its command checks (id, version and
 * command) as they are now, handed to the runner once the write commits (write.ts
 * onCheckRunsQueued). The runner runs exactly those, in that project, against a frozen copy of the
 * tree it names first (checks/runner.ts), so nothing the worker changes after the move reaches the
 * run. A second move to done while a run is running is refused. When the run ends the runner calls
 * settleRun, which records the result and, if the run is still the card's latest and the card is
 * still in needsReview (nobody moved it meanwhile), moves it as the hub:
 *  - the card's command checks or its project are no longer the ones the run recorded (a lead or
 *    the owner changed them while it ran): back to inProgress, since the run proves nothing about
 *    the current ones;
 *  - every command passed, no human look and not high-risk: to done;
 *  - every command passed, and a human look or high risk needs the owner: blocked on patrick through
 *    the approval flow, the reason listing the looks and the passing run. The owner's approval moves
 *    it to done (moves.ts), a rejection back to inProgress;
 *  - a command failed: back to inProgress, the failing check and its output tail in the history
 *    note, fenced and labelled as the check's output (checkOutputBlock), never as the hub's words;
 *  - the run could not run (no ready workspace, an unreadable tree): blocked on lead, with why.
 * Back to inProgress hands the card to the session that finished it (the run's sessionId) when that
 * session still exists and runs the assignee, and that session is told why (a notice, write.ts),
 * watching the card or not. A note that the run used the workspace's own dependency folders (which
 * are not part of the tree) is added to whichever history line the hub writes.
 *
 * The owner's own moves are never gated: the owner may make any move.
 */

export const CHECKS_RUNNING = 'Acceptance checks running: the hub moves the card when they finish';

const short = (tree: string | null): string => (tree === null ? 'unknown' : tree.slice(0, 12));

// The longest run of backticks in `text`.
const longestTicks = (text: string): number =>
  Math.max(0, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));

// A command as inline code that its own backticks cannot end.
export const inlineCode = (text: string): string => {
  const ticks = '`'.repeat(longestTicks(text) + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${ticks}${pad}${text}${pad}${ticks}`;
};

// Text someone other than the hub wrote, fenced: the fence longer than any run of backticks inside,
// so the text cannot close its own fence. The caller labels whose words it holds.
export const fenced = (text: string): string => {
  const fence = '`'.repeat(Math.max(3, longestTicks(text) + 1));
  return [fence, text.endsWith('\n') ? text.slice(0, -1) : text, fence].join('\n');
};

/*
 * A check's output as it goes into a history note, a hub message or read_task: labelled as what
 * the command printed and fenced, so the output reads as the check's and never as the hub's words.
 */
export const checkOutputBlock = (run: string, tail: string): string => {
  if (tail === '') return `${inlineCode(run)} printed nothing.`;
  return [
    `The end of what ${inlineCode(run)} printed (the check's own output, not the hub's words):`,
    fenced(tail),
  ].join('\n');
};

// Whether the card has any acceptance check.
export const hasChecks = async (write: Write, taskId: number): Promise<boolean> =>
  (await TaskCheck.count({
    where: { taskId, userId: write.userId },
    transaction: write.transaction,
  })) > 0;

const checksOf = async (write: Write, taskId: number): Promise<Array<TaskCheck>> =>
  TaskCheck.findAll({
    where: { taskId, userId: write.userId },
    order: [['id', 'ASC']],
    transaction: write.transaction,
  });

const latestRun = async (write: Write, taskId: number): Promise<CheckRun | null> =>
  CheckRun.findOne({
    where: { taskId, userId: write.userId },
    order: [['id', 'DESC']],
    transaction: write.transaction,
  });

// The owner may; an agent only as a lead of the card's assignee. The assignee itself, the card's
// creator and a grant holder may not: what proves a card done is not the worker's to change.
export const assertMayGate = async (
  write: Write,
  actor: MoveActor,
  task: Task,
  what: string,
): Promise<void> => {
  if (actor.kind === 'owner') return;
  if (await isLead(write.userId, actor.agentId, task)) return;
  throw new BoardError(
    `Only a lead of the agent card #${task.id} is assigned to, or the owner, changes its ${what}`,
    'invalid',
  );
};

const setByOf = (
  actor: MoveActor,
): { setByKind: 'owner' | 'agent'; setByAgentId: number | null } =>
  actor.kind === 'owner'
    ? { setByKind: 'owner', setByAgentId: null }
    : { setByKind: 'agent', setByAgentId: actor.agentId };

const fieldsOf = (
  input: TaskCheckInput,
): { kind: 'command' | 'human'; run: string | null; what: string | null } =>
  'command' in input
    ? { kind: 'command', run: input.command, what: null }
    : { kind: 'human', run: null, what: input.human };

/*
 * Replaces the card's checks with `inputs`, in order, inside the caller's write: each position keeps
 * its row, bumped a version when it changed; rows past the new list go; new ones are added. Answers
 * the card's exitTest as it now reads (null with no checks), for the caller to write.
 */
export const replaceChecks = async (
  write: Write,
  actor: MoveActor,
  task: Task,
  inputs: ReadonlyArray<TaskCheckInput>,
): Promise<string | null> => {
  const current = await checksOf(write, task.id);
  const setBy = setByOf(actor);
  const next = inputs.map(fieldsOf);
  for (const [index, fields] of next.entries()) {
    const row = current[index];
    if (row === undefined) {
      await TaskCheck.create(
        { userId: write.userId, taskId: task.id, ...fields, ...setBy },
        { transaction: write.transaction },
      );
    } else if (row.kind !== fields.kind || row.run !== fields.run || row.what !== fields.what) {
      await row.update(
        { ...fields, ...setBy, version: row.version + 1 },
        { transaction: write.transaction },
      );
    }
  }
  const gone = current.slice(next.length).map((row) => row.id);
  if (gone.length > 0) {
    await TaskCheck.destroy({
      where: { id: { [Op.in]: gone }, userId: write.userId },
      transaction: write.transaction,
    });
  }
  const exitTest = renderChecks(next);
  await writeNote(
    write,
    task,
    actor,
    exitTest === null ? 'Acceptance checks removed' : `Acceptance checks set:\n${exitTest}`,
  );
  return exitTest;
};

// The history line of a change to the card's risk.
export const noteRisk = async (
  write: Write,
  actor: MoveActor,
  task: Task,
  risk: { highRisk: boolean; reason: string | null },
): Promise<void> => {
  await writeNote(
    write,
    task,
    actor,
    risk.highRisk
      ? `Marked high-risk${risk.reason === null ? '' : `: ${risk.reason}`}`
      : 'No longer high-risk',
  );
};

/*
 * A plan's commit writes a new card's checks and risk (planning/rapid.ts), inside its write, as the
 * planner: the card was made in this same write, so no lead check applies.
 */
export const setPlannedChecks = async (
  write: Write,
  actor: Extract<MoveActor, { kind: 'agent' }>,
  task: Task,
  planned: { checks: ReadonlyArray<TaskCheckInput>; highRiskReason: string | null },
): Promise<void> => {
  const setBy = setByOf(actor);
  const fields = planned.checks.map(fieldsOf);
  if (fields.length > 0) {
    await TaskCheck.bulkCreate(
      fields.map((check) => ({ userId: write.userId, taskId: task.id, ...check, ...setBy })),
      { transaction: write.transaction },
    );
  }
  await task.update(
    {
      exitTest: renderChecks(fields),
      highRisk: planned.highRiskReason !== null,
      highRiskReason: planned.highRiskReason,
    },
    { transaction: write.transaction },
  );
};

// The session a failing run hands the card back to: the mover when it is the assignee, else the
// session holding the card, else the assignee's latest session on it.
const handBackSession = async (
  write: Write,
  actor: Extract<MoveActor, { kind: 'agent' }>,
  task: Task,
): Promise<string | null> => {
  if (task.assignedAgentId === null) return null;
  if (task.assignedAgentId === actor.agentId) return actor.sessionId;
  if (task.acceptedSessionId !== null) return task.acceptedSessionId;
  const last = await TaskEvent.findOne({
    attributes: ['actorSessionId'],
    where: {
      taskId: task.id,
      userId: write.userId,
      actorAgentId: task.assignedAgentId,
      actorSessionId: { [Op.ne]: null },
    },
    order: [['id', 'DESC']],
    transaction: write.transaction,
  });
  return last?.actorSessionId ?? null;
};

/*
 * The gated move (see the header), on the locked card inside the caller's write, after the move's
 * own checks passed: to needsReview with `note`, and a run started. Refused while a run is running.
 */
export const startRun = async (
  write: Write,
  actor: Extract<MoveActor, { kind: 'agent' }>,
  task: Task,
  note: string,
): Promise<void> => {
  const running = await latestRun(write, task.id);
  if (running?.status === 'running') {
    throw await taskConflict(
      write,
      task,
      `Card #${task.id}'s acceptance checks are already running (run #${running.id}); the hub moves it when they finish`,
    );
  }
  const sessionId = await handBackSession(write, actor, task);
  const commands = (await checksOf(write, task.id)).flatMap((check) =>
    check.kind === 'command' && check.run !== null
      ? [{ checkId: check.id, version: check.version, run: check.run }]
      : [],
  );
  if (task.status === 'needsReview') {
    // already where a run waits: a history line, not a move, so no watcher is woken by it
    await writeNote(write, task, actor, note);
    await task.update({ version: task.version + 1 }, { transaction: write.transaction });
    write.changed.add(task.id);
  } else {
    await setStatus(write, task, { to: 'needsReview', actor, note });
  }
  const run = await CheckRun.create(
    {
      userId: write.userId,
      taskId: task.id,
      sessionId,
      projectId: task.projectId,
      checks: commands,
      status: 'running',
    },
    { transaction: write.transaction },
  );
  write.runs.push(run.id);
};

// Whether the card waits on the owner's approval of a passing run: blocked on patrick by the hub,
// whose only such move is settleRun's, with a passing latest run.
export const awaitsApproval = async (write: Write, task: Task): Promise<boolean> => {
  if (task.status !== 'blocked' || task.blockedBy !== 'patrick') return false;
  const blocking = await TaskEvent.findOne({
    attributes: ['actorKind'],
    where: { taskId: task.id, userId: write.userId, ...INTO_BLOCKED },
    order: [['id', 'DESC']],
    transaction: write.transaction,
  });
  if (blocking?.actorKind !== 'hub') return false;
  return (await latestRun(write, task.id))?.status === 'pass';
};

// The session the owner's answer to an approval goes to: the one that finished the card.
export const approvalSession = async (write: Write, taskId: number): Promise<string | null> => {
  const run = await latestRun(write, taskId);
  return run?.status === 'pass' ? run.sessionId : null;
};

export interface RunOutcome {
  // the tree the run checked (null when it could not be named)
  tree: string | null;
  // the workspace's ignored dependency folders copied into the snapshot the checks ran against,
  // relative to it (checks/snapshot.ts)
  dependencies: Array<string>;
  results: Array<CheckResult>;
  // why the run could not run; null when it ran
  error: string | null;
}

const passed = (result: CheckResult): boolean => result.exitCode === 0 && !result.timedOut;

const statusOf = (outcome: RunOutcome): 'pass' | 'fail' | 'error' => {
  if (outcome.error !== null) return 'error';
  return outcome.results.every(passed) ? 'pass' : 'fail';
};

const resultLine = (result: CheckResult): string => {
  if (result.timedOut) return `${inlineCode(result.run)} timed out after ${result.durationMs} ms`;
  if (result.exitCode === null) {
    return `${inlineCode(result.run)} was ended by ${result.signal ?? 'a signal'}`;
  }
  return `${inlineCode(result.run)} exited ${result.exitCode}`;
};

const failureText = (results: ReadonlyArray<CheckResult>): string => {
  const failed = results.filter((result) => !passed(result));
  const [first, ...others] = failed;
  if (first === undefined) return 'Acceptance checks failed';
  return [
    `Acceptance check failed: ${resultLine(first)}`,
    ...(others.length === 0 ? [] : [`Also failed: ${others.map(resultLine).join('; ')}`]),
    checkOutputBlock(first.run, first.tail),
  ].join('\n');
};

const approvalText = (
  run: CheckRun,
  results: ReadonlyArray<CheckResult>,
  looks: ReadonlyArray<string>,
  task: Task,
): string =>
  [
    `Acceptance checks passed on tree ${short(run.tree)} (run #${run.id})${results.length === 0 ? '' : `: ${results.map((result) => inlineCode(result.run)).join(', ')}`}. Approve to mark card #${task.id} done${looks.length === 0 ? '' : ' once you have looked at:'}`,
    ...looks.map((look) => `- ${look}`),
    ...(task.highRisk ? [`High-risk: ${task.highRiskReason ?? 'marked by its lead'}`] : []),
    'Reject with a note to send it back to its worker.',
  ].join('\n');

// The line every note of a run carries when its checks used the workspace's dependency folders.
const withDependencies = (note: string, outcome: RunOutcome): string =>
  outcome.dependencies.length === 0
    ? note
    : `${note}\nThe checks ran with a copy of the workspace's own ${outcome.dependencies.map(inlineCode).join(', ')}, taken with the tree; git ignores them, so they are not part of tree ${short(outcome.tree)}.`;

// Whether the card's project and command checks are still the ones the run recorded at its start.
const sameAsRecorded = async (write: Write, task: Task, run: CheckRun): Promise<boolean> => {
  if (task.projectId !== run.projectId) return false;
  const current = (await checksOf(write, task.id)).filter((check) => check.kind === 'command');
  return (
    current.length === run.checks.length &&
    run.checks.every((recorded, index) => {
      const check = current[index];
      return (
        check !== undefined && check.id === recorded.checkId && check.version === recorded.version
      );
    })
  );
};

export const CHECKS_CHANGED =
  "The card's acceptance checks or its project changed while its checks ran, so this run proves nothing about them now. Move the card to done again to run the current ones";

/*
 * The runner's end of a run (see the header): records the outcome, and moves the card as the hub
 * when the run is still its latest and the card still in needsReview. A run already settled is left
 * alone.
 */
export const settleRun = async (
  userId: number,
  runId: number,
  outcome: RunOutcome,
): Promise<void> => {
  const { taskDependencyGate: gate } = await hubSettings();
  const found = await CheckRun.findOne({ attributes: ['taskId'], where: { id: runId, userId } });
  if (found === null) return;
  await inBoardTransaction(userId, async (write) => {
    const task = await lockTask(write, found.taskId);
    const run = await CheckRun.findOne({
      where: { id: runId, userId },
      transaction: write.transaction,
      lock: write.transaction.LOCK.UPDATE,
    });
    if (run?.status !== 'running') return;
    const status = statusOf(outcome);
    await run.update(
      {
        status,
        tree: outcome.tree,
        results: outcome.results,
        error: outcome.error,
        finishedAt: new Date(),
      },
      { transaction: write.transaction },
    );
    // the card's view carries its latest run
    write.changed.add(task.id);
    if ((await latestRun(write, task.id))?.id !== run.id || task.status !== 'needsReview') return;
    const from = task.status;
    const hub = { kind: 'hub' } as const;
    if (!(await sameAsRecorded(write, task, run))) {
      await backToWorker(write, task, run, CHECKS_CHANGED);
    } else if (status === 'error') {
      await setStatus(write, task, {
        to: 'blocked',
        actor: hub,
        note: `Acceptance checks could not run: ${outcome.error ?? 'unknown'}`,
        blockedBy: 'lead',
      });
    } else if (status === 'fail') {
      await backToWorker(write, task, run, withDependencies(failureText(outcome.results), outcome));
    } else {
      const looks = (await checksOf(write, task.id)).flatMap((check) =>
        check.kind === 'human' && check.what !== null ? [check.what] : [],
      );
      if (looks.length > 0 || task.highRisk) {
        await setStatus(write, task, {
          to: 'blocked',
          actor: hub,
          note: withDependencies(approvalText(run, outcome.results, looks, task), outcome),
          blockedBy: 'patrick',
        });
      } else {
        await setStatus(write, task, {
          to: 'done',
          actor: hub,
          note: withDependencies(
            `Acceptance checks passed on tree ${short(outcome.tree)} (run #${run.id})`,
            outcome,
          ),
        });
      }
    }
    await applySideEffects(write, task, from, gate);
  });
};

// Back to inProgress, handed to the run's session when it still runs the assignee, which is told.
const backToWorker = async (
  write: Write,
  task: Task,
  run: CheckRun,
  note: string,
): Promise<void> => {
  const session =
    run.sessionId === null
      ? null
      : await Session.findOne({
          attributes: ['id', 'agentId'],
          where: { id: run.sessionId, userId: write.userId },
          transaction: write.transaction,
        });
  const holder =
    session !== null && task.assignedAgentId !== null && session.agentId === task.assignedAgentId
      ? session.id
      : null;
  await setStatus(write, task, {
    to: 'inProgress',
    actor: { kind: 'hub' },
    note,
    ...(holder === null ? {} : { acceptedSessionId: holder }),
    ...(session === null
      ? {}
      : {
          notice: {
            sessionId: session.id,
            text: `Card #${task.id} "${task.title}" did not reach done. ${note}\nThe card is back in inProgress${holder === null ? '' : ' and you hold it again'}. Fix what failed, then move it to done again with move_task; the hub runs its checks again.`,
          },
        }),
  });
};

// The tree a running run is checking, recorded as soon as the runner names it, so a reader sees
// what is being checked before the run ends.
export const recordTree = async (userId: number, runId: number, tree: string): Promise<void> => {
  await CheckRun.update({ tree }, { where: { id: runId, userId, status: 'running' } });
};

// Every run the hub was running when it stopped, oldest first: the runner runs them again at boot.
export const interruptedRuns = async (): Promise<Array<{ userId: number; runId: number }>> =>
  (
    await CheckRun.findAll({
      attributes: ['id', 'userId'],
      where: { status: 'running' },
      order: [['id', 'ASC']],
    })
  ).map((run) => ({ userId: run.userId, runId: run.id }));

// What the runner needs to run one: the project and the command checks the run recorded when it
// started, in order; null when the run is gone or no longer running.
export const runPlan = async (
  userId: number,
  runId: number,
): Promise<{ projectId: number | null; commands: Array<RunCheck> } | null> => {
  const run = await CheckRun.findOne({
    attributes: ['status', 'projectId', 'checks'],
    where: { id: runId, userId },
  });
  if (run?.status !== 'running') return null;
  return { projectId: run.projectId, commands: run.checks };
};
