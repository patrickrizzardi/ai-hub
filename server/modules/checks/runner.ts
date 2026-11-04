import type { CheckResult } from '../../../shared/validation/Checks';
import Project from '../../database/models/Project';
import { interruptedRuns, recordTree, runPlan, settleRun } from '../board/checks';
import type { RunOutcome } from '../board/checks';
import { onCheckRunsQueued } from '../board/write';
import { launchCwd } from '../projects/launch';
import { makeCheckRunScratch } from '../projects/workspace';
import { dropScratch } from '../sandbox/bwrap';
import { runCommand } from './run';
import { takeSnapshot } from './snapshot';

/*
 * Runs the acceptance check runs the board starts (board/checks.ts startRun), at most
 * MAX_CONCURRENT_RUNS at once across the hub; the rest wait in order. One run uses only what it
 * recorded when it started: the card's project then, and its command checks then (runPlan). In
 * that project's workspace (projects/launch.ts launchCwd: a ready project's own directory) it:
 *  1. takes a snapshot of the workspace inside a sandbox (snapshot.ts): names the tree it checks and
 *     writes that tree's files, with the workspace's ignored dependency folders, into the run's
 *     scratch directory, the frozen copy; then records the tree on the run, before anything runs;
 *  2. runs each command check in order against the frozen copy alone (run.ts), every one of them,
 *     failing or not, so the result lists them all;
 *  3. hands the outcome to the board (settleRun), which records it and moves the card.
 * The hub process itself reads nothing in the workspace by path, so no link the worker swaps in
 * leads it anywhere. The run's scratch directory lives under the workspaces' scratch root
 * (projects/workspace.ts makeCheckRunScratch), removed when the run ends and swept at start-up.
 * A card with no ready workspace, or whose tree cannot be read, settles as an error with why, and
 * so does a run whose settling itself fails, so no run stays running.
 *
 * The queue is process memory. The runner takes no run until rerunInterrupted has queued every run
 * a previous process left `running` (createApp calls it at start), so those go first and none is
 * queued twice; no card waits in needsReview on a run nobody runs. Nothing here throws to its
 * caller: a failure is logged and settled as an error. A failure is logged by its message alone:
 * a database error carries the query's parameters, which hold the checks' output.
 */

// Each run holds a sandbox and a test process; two keeps a busy board from starving the hub.
export const MAX_CONCURRENT_RUNS = 2;

const waiting: Array<{ userId: number; runId: number }> = [];
// the runs waiting or running, so a run is never queued twice
const queued = new Set<number>();
let active = 0;
// whether rerunInterrupted has run, until which nothing is taken
let started = false;

const errorOutcome = (error: string): RunOutcome => ({
  tree: null,
  dependencies: [],
  results: [],
  error,
});

// What is logged of a failure: its message, never the error whole (see the header).
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const outcomeOf = async (userId: number, runId: number): Promise<RunOutcome | null> => {
  const plan = await runPlan(userId, runId);
  if (plan === null) return null;
  const project =
    plan.projectId === null
      ? null
      : await Project.findOne({
          attributes: ['status', 'workspacePath'],
          where: { id: plan.projectId, userId },
        });
  const cwd = project === null ? null : await launchCwd(project);
  if (cwd === null) return errorOutcome('the card is not in a project whose workspace is ready');
  const scratch = makeCheckRunScratch();
  try {
    const snapshot = await takeSnapshot(cwd, scratch);
    if (snapshot === null) {
      return errorOutcome("the project's workspace is not a git repository the hub can read");
    }
    await recordTree(userId, runId, snapshot.tree);
    const results: Array<CheckResult> = [];
    for (const command of plan.commands) {
      results.push({
        checkId: command.checkId,
        run: command.run,
        ...(await runCommand({
          cwd,
          tree: snapshot.copy,
          scratchIn: scratch,
          command: command.run,
        })),
      });
    }
    return {
      tree: snapshot.tree,
      dependencies: snapshot.dependencies,
      results,
      error: null,
    };
  } finally {
    dropScratch(scratch);
  }
};

const execute = async (userId: number, runId: number): Promise<void> => {
  const outcome = await outcomeOf(userId, runId).catch((error: unknown) => {
    console.error(`Check run ${runId} of user ${userId} failed: ${messageOf(error)}`);
    return errorOutcome('the hub failed while running the checks');
  });
  if (outcome === null) return;
  try {
    await settleRun(userId, runId, outcome);
  } catch (error) {
    // the result could not be recorded: the run settles as an error instead of staying running
    console.error(`Settling check run ${runId} of user ${userId} failed: ${messageOf(error)}`);
    await settleRun(userId, runId, errorOutcome('the hub failed while recording the result'));
  }
};

// Starts waiting runs while there is room; each that ends makes room for the next.
const pump = (): void => {
  if (!started || active >= MAX_CONCURRENT_RUNS) return;
  const next = waiting.shift();
  if (next === undefined) return;
  active += 1;
  execute(next.userId, next.runId)
    .catch((error: unknown) => {
      console.error(
        `Settling check run ${next.runId} of user ${next.userId} failed: ${messageOf(error)}`,
      );
    })
    .finally(() => {
      active -= 1;
      queued.delete(next.runId);
      pump();
    });
  pump();
};

export const queueRun = (userId: number, runId: number): void => {
  if (queued.has(runId)) return;
  queued.add(runId);
  waiting.push({ userId, runId });
  pump();
};

// Registers the runner for the runs board writes start (transport/app.ts).
export const watchCheckRuns = (): void => {
  onCheckRunsQueued((userId, runIds) => {
    for (const runId of runIds) queueRun(userId, runId);
  });
};

// At start: every run a previous process left running is queued ahead of any queued since, oldest
// first, and the runner starts taking runs. Answers how many it found.
export const rerunInterrupted = async (): Promise<number> => {
  const runs = await interruptedRuns();
  const fresh = runs.filter(({ runId }) => !queued.has(runId));
  for (const { runId } of fresh) queued.add(runId);
  waiting.unshift(...fresh);
  started = true;
  pump();
  return runs.length;
};
