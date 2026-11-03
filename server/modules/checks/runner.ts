import type { CheckResult } from '../../../shared/validation/Board';
import Project from '../../database/models/Project';
import { interruptedRuns, recordTree, runPlan, settleRun } from '../board/checks';
import type { RunOutcome } from '../board/checks';
import { onCheckRunsQueued } from '../board/write';
import { GitError } from '../git/errors';
import { git } from '../git/git';
import { launchCwd } from '../projects/launch';
import { runCommand } from './run';

/*
 * Runs the acceptance check runs the board starts (board/checks.ts startRun), at most
 * MAX_CONCURRENT_RUNS at once across the hub; the rest wait in order. One run, in the card's project
 * workspace (projects/launch.ts launchCwd: a ready project's own directory):
 *  1. names the tree it checks (git.ts workingTree) and records it on the run, before anything runs;
 *  2. runs each command check in order (run.ts), every one of them, failing or not, so the result
 *     lists them all;
 *  3. names the tree again, so a worker's edit while the checks ran is seen (the project is bound
 *     read-only, so the checks themselves cannot change it);
 *  4. hands the outcome to the board (settleRun), which records it and moves the card.
 * A card with no ready workspace, or whose tree cannot be read, settles as an error with why.
 *
 * The queue is process memory, and a run left `running` by a restart is run again at boot
 * (rerunInterrupted, main.ts), so no card waits in needsReview on a run nobody runs. Nothing here
 * throws to its caller: a failure is logged and settled as an error.
 */

// Each run holds a sandbox and a test process; two keeps a busy board from starving the hub.
export const MAX_CONCURRENT_RUNS = 2;

const waiting: Array<{ userId: number; runId: number }> = [];
let active = 0;

const errorOutcome = (error: string): RunOutcome => ({
  tree: null,
  treeAfter: null,
  results: [],
  error,
});

const treeOf = async (cwd: string): Promise<string | null> => {
  try {
    return await git.workingTree(cwd);
  } catch (error) {
    if (!(error instanceof GitError)) console.error(`Naming the tree of ${cwd} failed`, error);
    return null;
  }
};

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
  const tree = await treeOf(cwd);
  if (tree === null) {
    return errorOutcome("the project's workspace is not a git repository the hub can read");
  }
  await recordTree(userId, runId, tree);
  const results: Array<CheckResult> = [];
  for (const command of plan.commands) {
    results.push({
      checkId: command.id,
      run: command.run,
      ...(await runCommand({ cwd, command: command.run })),
    });
  }
  return { tree, treeAfter: await treeOf(cwd), results, error: null };
};

const execute = async (userId: number, runId: number): Promise<void> => {
  const outcome = await outcomeOf(userId, runId).catch((error: unknown) => {
    console.error(`Check run ${runId} of user ${userId} failed`, error);
    return errorOutcome('the hub failed while running the checks');
  });
  if (outcome !== null) await settleRun(userId, runId, outcome);
};

// Starts waiting runs while there is room; each that ends makes room for the next.
const pump = (): void => {
  if (active >= MAX_CONCURRENT_RUNS) return;
  const next = waiting.shift();
  if (next === undefined) return;
  active += 1;
  execute(next.userId, next.runId)
    .catch((error: unknown) => {
      console.error(`Settling check run ${next.runId} of user ${next.userId} failed`, error);
    })
    .finally(() => {
      active -= 1;
      pump();
    });
  pump();
};

export const queueRun = (userId: number, runId: number): void => {
  waiting.push({ userId, runId });
  pump();
};

// Registers the runner for the runs board writes start (transport/app.ts).
export const watchCheckRuns = (): void => {
  onCheckRunsQueued((userId, runIds) => {
    for (const runId of runIds) queueRun(userId, runId);
  });
};

// At boot: every run a previous process left running is run again, oldest first.
export const rerunInterrupted = async (): Promise<number> => {
  const runs = await interruptedRuns();
  for (const { userId, runId } of runs) queueRun(userId, runId);
  return runs.length;
};
