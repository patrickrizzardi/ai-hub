import * as v from 'valibot';
import type Project from '../../database/models/Project';
import { evaluatePullsAtHeadSoon } from '../autoMerge';
import { collectWatchesOfRunSoon } from '../ciRunWatch';
import { messageOpenersAtHead } from '../ciWake';
import { wakeGithubWaiters } from '../githubEvents';
import { refreshCiAtHeadSoon } from '../githubPulls';
import { snapshotOf } from '../sessions';
import { asGithub, gitTokenOf, repoProjectFrom } from '../worktrees';
import type { DeliveryAnswer } from './answer';
import { handled, ignored } from './answer';

const CI_EVENTS = ['check_suite', 'check_run', 'workflow_run', 'status'] as const;
export type CiEvent = (typeof CI_EVENTS)[number];

export const isCiEvent = (event: string): event is CiEvent =>
  CI_EVENTS.some((known) => known === event);

const HeadOfCiSchema = v.object({
  action: v.optional(v.string()),
  state: v.optional(v.string()),
  sha: v.optional(v.string()),
  check_suite: v.optional(v.object({ head_sha: v.string() })),
  check_run: v.optional(v.object({ head_sha: v.string() })),
  workflow_run: v.optional(
    v.object({
      head_sha: v.string(),
      id: v.optional(v.number()),
      head_branch: v.optional(v.nullable(v.string())),
    }),
  ),
});

const headShaOf = (
  event: CiEvent,
  body: v.InferOutput<typeof HeadOfCiSchema>,
): string | undefined => (event === 'status' ? body.sha : body[event]?.head_sha);

const finishes = (event: CiEvent, body: v.InferOutput<typeof HeadOfCiSchema>): boolean =>
  event === 'status'
    ? body.state !== undefined && body.state !== 'pending'
    : body.action === 'completed';

export const handleCi = (
  event: CiEvent,
  body: unknown,
  projects: ReadonlyArray<Project>,
): DeliveryAnswer => {
  const parsed = v.safeParse(HeadOfCiSchema, body);
  const headSha = parsed.success ? headShaOf(event, parsed.output) : undefined;
  if (!parsed.success || headSha === undefined) {
    return ignored(`a ${event} delivery that names no head commit`);
  }
  const done = finishes(event, parsed.output);
  const run = event === 'workflow_run' ? parsed.output.workflow_run : undefined;
  for (const row of projects) {
    const project = asGithub(repoProjectFrom(row));
    wakeGithubWaiters({ projectId: project.id, headSha, runId: run?.id });
    if (run?.id !== undefined) {
      collectWatchesOfRunSoon({
        projectId: project.id,
        runId: run.id,
        branch: run.head_branch ?? null,
      });
    }
    refreshCiAtHeadSoon({
      userId: project.userId,
      projectId: project.id,
      headSha,
      readCiSnapshot: async (head) =>
        snapshotOf(await gitTokenOf(project.userId), project.slug, head),
      after: async () => {
        await messageOpenersAtHead(project, await gitTokenOf(project.userId), headSha);
      },
    });
    if (done) evaluatePullsAtHeadSoon(project.userId, project.id, headSha);
  }
  return handled();
};
