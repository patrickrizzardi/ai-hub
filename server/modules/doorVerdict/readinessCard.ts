import { Op } from 'sequelize';
import Project from '../../database/models/Project';
import Task from '../../database/models/Task';
import { withProjectLock } from '../worktrees/lock';
import { fileCard } from '../rulesSync/conflicts';

/*
 * The one card the hub files for the owner when a project is not ready for auto-merge
 * (readiness.ts): unassigned and blocked on the owner, in the Inbox, titled
 * "Get <project> ready for auto-merge: missing <list>". The owner approving it is the confirmation
 * to onboard the project. Filed only while the project has no card of this title prefix that is
 * not done or cancelled, whatever the pull requests there, so any number of verdicts file one; the
 * check and the filing run under the project's lock, so two verdicts at once file one too. Only a
 * project whose merge switch is 'gated' gets one: with 'always' the owner has declined the gate
 * and every merge goes to them anyway, with 'never' nothing waits. Nothing
 * here is thrown: a failure is logged, because a verdict must not fail over the card.
 */

const TITLE_MAX = 300;

export const readinessCardPrefix = (projectName: string): string =>
  `Get ${projectName} ready for auto-merge:`;

const titleOf = (projectName: string, missing: ReadonlyArray<string>): string => {
  const title = `${readinessCardPrefix(projectName)} missing ${missing.join('; ')}`;
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title;
};

export const fileReadinessCard = async (
  userId: number,
  projectId: number,
  missing: ReadonlyArray<string>,
): Promise<void> => {
  if (missing.length === 0) return;
  try {
    const project = await Project.findOne({
      where: { id: projectId, userId },
      attributes: ['name', 'gitApprovals'],
    });
    if (project === null || project.gitApprovals.merge !== 'gated') return;
    await withProjectLock(projectId, async () => {
      const open = await Task.findOne({
        where: {
          userId,
          projectId,
          title: { [Op.startsWith]: readinessCardPrefix(project.name) },
          status: { [Op.notIn]: ['done', 'cancelled'] },
        },
      });
      if (open !== null) return;
      await fileCard(userId, projectId, {
        title: titleOf(project.name, missing),
        reason: `The hub refuses to auto-merge pull requests in ${project.name} until it is ready: missing ${missing.join('; ')}.`,
        notes: [
          `The hub's auto-merge gate found ${project.name} not ready, so every pull request there waits for you.`,
          `Missing:\n${missing.map((item) => `- ${item}`).join('\n')}`,
          `To decline, set merges to "always ask" for this project (Git tab of the project settings, or PUT /api/v1/projects/${projectId}/git-approvals with {"merge": "always"}): the hub then files no readiness card for it, and every pull request goes to you as before.`,
          'Each stack declares its own checks in `verification.json` at the repository root (each category mapped to the CI check that enforces it, or marked n/a with a reason), and the base branch must require those checks. Approving this card is your confirmation to onboard the project.',
        ].join('\n\n'),
      });
    });
  } catch (error) {
    console.error(`Filing the auto-merge readiness card of project ${projectId} failed`, error);
  }
};
