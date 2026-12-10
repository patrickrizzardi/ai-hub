import { Op } from 'sequelize';
import Task from '../../database/models/Task';
import { shownText } from '../worktrees/errors';
import type { RepoProject } from '../worktrees/project';
import { RuleFormatError } from './repoFormat';
import { PUBLISH_FAILED_TITLE, closeCard, reportPublishFailure } from './conflicts';

/*
 * What the rules sync remembers of each project's last passes, in memory only (a hub restart forgets
 * it, and the hub's start runs a pass for every project anyway). A pass that fails is retried by the
 * reconcile pass (worktrees/reconcile.ts runs rulesSyncRetriesDue's projects again, trigger.ts), so a failure that was only a bad
 * moment, such as a Prettier timeout on a loaded machine, passes by itself. The owner gets the
 * "cannot publish" card only for a failure still there on the pass after (REPORT_AFTER_FAILED_PASSES),
 * and a pass that succeeds closes the open card.
 */

const REPORT_AFTER_FAILED_PASSES = 2;

export interface PassFailure {
  why: string;
  // whether the owner is told when the failure repeats; false for a failure that only asks for a retry
  report: boolean;
}

interface FailureRun {
  userId: number;
  // failed passes in a row that the owner is told about when they repeat
  reportable: number;
  // when the last failed pass was recorded
  at: number;
}

const failing = new Map<number, FailureRun>();

// The projects whose last pass failed and no pass has been recorded for since `since`.
export const rulesSyncRetriesDue = (since: number): Array<{ userId: number; projectId: number }> =>
  [...failing]
    .filter(([, run]) => run.at < since)
    .map(([projectId, run]) => ({ userId: run.userId, projectId }));

// A project that is gone or no longer synced has nothing to retry.
export const forgetRulesSyncFailures = (projectId: number): void => {
  failing.delete(projectId);
};

export const recordFailedPass = async (
  userId: number,
  projectId: number,
  failure: PassFailure,
): Promise<void> => {
  const run = failing.get(projectId) ?? { userId, reportable: 0, at: 0 };
  run.reportable = failure.report ? run.reportable + 1 : 0;
  run.at = Date.now();
  failing.set(projectId, run);
  if (run.reportable >= REPORT_AFTER_FAILED_PASSES) {
    await reportPublishFailure(userId, projectId, failure.why);
  }
};

export const recordSucceededPass = async (userId: number, projectId: number): Promise<void> => {
  failing.delete(projectId);
  try {
    const open = await Task.findAll({
      where: {
        userId,
        projectId,
        title: PUBLISH_FAILED_TITLE,
        status: { [Op.notIn]: ['done', 'cancelled'] },
      },
    });
    for (const card of open) {
      await closeCard(userId, card.id, 'A rules sync pass for this project succeeded.', 'done');
    }
  } catch (error) {
    console.warn(
      `Rules sync of project ${projectId}: could not close the publish failure card (${shownText(error) ?? 'unexpected error'})`,
    );
  }
};

// A pass that threw: a repository whose Prettier cannot be used is reported when it repeats; anything
// else is only retried. Nothing is written by a pass that threw.
export const recordPassError = async (project: RepoProject, error: unknown): Promise<void> => {
  if (error instanceof RuleFormatError) {
    console.warn(`Rules sync of project ${project.id} refused: ${error.message}`);
    await recordFailedPass(project.userId, project.id, { why: error.message, report: true });
    return;
  }
  const shown = shownText(error);
  console.warn(`Rules sync of project ${project.id} failed (${shown ?? 'unexpected error'})`);
  if (shown === null) console.error(error);
  await recordFailedPass(project.userId, project.id, {
    why: shown ?? 'unexpected error',
    report: false,
  });
};
