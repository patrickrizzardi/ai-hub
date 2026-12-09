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

export const RuleSyncSchema = v.object({
  rules: v.nullable(v.array(v.string())),
  filesUrl: v.string(),
});

export type RuleSync = v.InferOutput<typeof RuleSyncSchema>;

export const PullRowSchema = v.object({
  number: v.number(),
  title: v.string(),
  state: v.picklist(pullStates),
  draft: v.boolean(),
  updatedAt: v.string(),
  endedAt: v.nullable(v.string()),
  headSha: v.string(),
  htmlUrl: v.string(),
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
  truncated: v.boolean(),
  pulls: v.array(PullRowSchema),
});

export type ProjectPulls = v.InferOutput<typeof ProjectPullsSchema>;
