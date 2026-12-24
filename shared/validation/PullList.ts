import * as v from 'valibot';
import { doorVerdicts } from './DoorVerdict';

export const pullStates = ['open', 'merged', 'closed'] as const;

export const pullListStates = ['ok', 'failed', 'noGithub'] as const;

export const PullVerdictSchema = v.object({
  kind: v.picklist(doorVerdicts),
  headSha: v.string(),
  computedAt: v.string(),
  onOlderHead: v.boolean(),
});

export type PullVerdict = v.InferOutput<typeof PullVerdictSchema>;

/*
 * `rowUpdated` kind `pullVerdict` (RowUpdated.ts): the verdict the hub just stored for a pull
 * request's head, pushed to the project's owner whether a person asked for it or the hub's sweep
 * made it (modules/doorVerdict/sweep.ts). `onOlderHead` is false: the row is for the head it names,
 * and the client sets it by comparing that head with the one its list holds.
 */
export const PullVerdictPushSchema = v.object({
  projectId: v.number(),
  prNumber: v.number(),
  verdict: PullVerdictSchema,
});

export type PullVerdictPush = v.InferOutput<typeof PullVerdictPushSchema>;

export const RuleSyncSchema = v.object({
  rules: v.nullable(v.array(v.string())),
  filesUrl: v.string(),
});

export type RuleSync = v.InferOutput<typeof RuleSyncSchema>;

export const ciStatuses = ['none', 'pending', 'pass', 'fail'] as const;

/*
 * The CI of a pull request's head commit as the hub last stored it (modules/githubPulls): `status`
 * is none when no check has registered, pending while any check or workflow run is unfinished, fail
 * when any finished check failed, else pass. `headSha` is the head those counts were computed for;
 * after a push it differs from the row's headSha until the new head's checks are stored.
 */
export const PullCiSchema = v.object({
  status: v.picklist(ciStatuses),
  passed: v.number(),
  failed: v.number(),
  pending: v.number(),
  skipped: v.number(),
  headSha: v.string(),
});

export type PullCi = v.InferOutput<typeof PullCiSchema>;

/*
 * The fields of a pull request the hub stores from GitHub's deliveries (never read from GitHub when
 * a client asks): the row the pulls list holds, less the verdict, drive count and rule sync, which
 * the hub computes at read time. `syncedAt` is when a delivery or a backup pass last confirmed it.
 */
export const StoredPullSchema = v.object({
  number: v.number(),
  title: v.string(),
  state: v.picklist(pullStates),
  draft: v.boolean(),
  updatedAt: v.string(),
  endedAt: v.nullable(v.string()),
  headSha: v.string(),
  headRef: v.string(),
  baseRef: v.string(),
  htmlUrl: v.string(),
  ci: PullCiSchema,
  syncedAt: v.string(),
});

export type StoredPull = v.InferOutput<typeof StoredPullSchema>;

/*
 * `rowUpdated` kind `pull` (RowUpdated.ts): a pull request's stored row changed (a delivery or a
 * backup pass changed its state, draft, head, title, CI or merged/closed time), pushed to the
 * project's owner. The client swaps it into its list by (projectId, pull.number), keeping the
 * verdict and drive count it holds; a number it does not hold is a new row.
 */
export const PullPushSchema = v.object({
  projectId: v.number(),
  pull: StoredPullSchema,
});

export type PullPush = v.InferOutput<typeof PullPushSchema>;

export const PullRowSchema = v.object({
  number: v.number(),
  title: v.string(),
  state: v.picklist(pullStates),
  draft: v.boolean(),
  updatedAt: v.string(),
  endedAt: v.nullable(v.string()),
  headSha: v.string(),
  headRef: v.string(),
  baseRef: v.string(),
  htmlUrl: v.string(),
  ci: PullCiSchema,
  syncedAt: v.string(),
  verdict: v.nullable(PullVerdictSchema),
  driveCount: v.number(),
  ruleSync: v.nullable(RuleSyncSchema),
});

export type PullRow = v.InferOutput<typeof PullRowSchema>;

export const ProjectPullsSchema = v.object({
  projectId: v.number(),
  name: v.string(),
  slug: v.nullable(v.string()),
  state: v.picklist(pullListStates),
  error: v.nullable(v.string()),
  closedTruncated: v.boolean(),
  // when the hub last confirmed this project's pull requests from GitHub; null before the first sync
  syncedAt: v.nullable(v.string()),
  pulls: v.array(PullRowSchema),
});

export type ProjectPulls = v.InferOutput<typeof ProjectPullsSchema>;
