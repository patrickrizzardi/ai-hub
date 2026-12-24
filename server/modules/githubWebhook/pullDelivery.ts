import * as v from 'valibot';
import type Project from '../../database/models/Project';
import { evaluatePullSoon, withdrawForEndedPull } from '../autoMerge';
import { wakeGithubWaiters } from '../githubEvents';
import { listedPullOfPayload, PullPayloadSchema, storePull } from '../githubPulls';
import type { DeliveryAnswer } from './answer';
import { handled, ignored } from './answer';
import { refreshAfterPushSoon } from './pushDelivery';

const PullRequestEventSchema = v.object({
  action: v.string(),
  pull_request: v.object({
    ...PullPayloadSchema.entries,
    merged: v.optional(v.boolean()),
  }),
});

const EVALUATED_ACTIONS = ['ready_for_review', 'synchronize'];

export const handlePullRequest = async (
  body: unknown,
  projects: ReadonlyArray<Project>,
): Promise<DeliveryAnswer> => {
  const parsed = v.safeParse(PullRequestEventSchema, body);
  if (!parsed.success) return ignored('a pull_request delivery that names no pull request');
  const { action, pull_request: pull } = parsed.output;
  for (const project of projects) {
    await storePull(project.userId, project.id, listedPullOfPayload(pull));
    wakeGithubWaiters({ projectId: project.id });
    if (EVALUATED_ACTIONS.includes(action)) {
      evaluatePullSoon(project.userId, project.id, pull.number);
    }
    if (action === 'closed') {
      await withdrawForEndedPull(
        project.userId,
        project.id,
        pull.number,
        pull.merged === true ? 'merged' : 'closed',
      );
      refreshAfterPushSoon(project.userId, project.id);
    }
  }
  return handled();
};
