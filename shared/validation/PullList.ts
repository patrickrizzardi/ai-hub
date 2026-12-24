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

const ciStatuses = ['none', 'pending', 'pass', 'fail'] as const;

const PullCiSchema = v.object({
  status: v.picklist(ciStatuses),
  passed: v.number(),
  failed: v.number(),
  pending: v.number(),
  skipped: v.number(),
  headSha: v.string(),
  failedChecks: v.array(v.string()),
});

export type PullCi = v.InferOutput<typeof PullCiSchema>;

const PullProofSchema = v.object({
  driven: v.number(),
  total: v.number(),
});

export type PullProof = v.InferOutput<typeof PullProofSchema>;

const StoredPullSchema = v.object({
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
  proof: v.nullable(PullProofSchema),
  holdReason: v.nullable(v.string()),
  openedBy: v.nullable(v.string()),
});

export type StoredPull = v.InferOutput<typeof StoredPullSchema>;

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
  proof: v.nullable(PullProofSchema),
  holdReason: v.nullable(v.string()),
  openedBy: v.nullable(v.string()),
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
  syncedAt: v.nullable(v.string()),
  syncFailing: v.boolean(),
  pulls: v.array(PullRowSchema),
});

export type ProjectPulls = v.InferOutput<typeof ProjectPullsSchema>;
