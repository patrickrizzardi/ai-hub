import * as v from 'valibot';
import { PullRowSchema, pullListStates } from './PullList';

export const SessionPullRowSchema = v.object({
  ...PullRowSchema.entries,
  projectId: v.number(),
  projectName: v.string(),
  openedBySessionId: v.string(),
  openedByAgent: v.nullable(v.string()),
});

export type SessionPullRow = v.InferOutput<typeof SessionPullRowSchema>;

export const SessionPullsProjectSchema = v.object({
  projectId: v.number(),
  name: v.string(),
  slug: v.nullable(v.string()),
  state: v.picklist(pullListStates),
  error: v.nullable(v.string()),
  syncedAt: v.nullable(v.string()),
  syncFailing: v.boolean(),
});

export type SessionPullsProject = v.InferOutput<typeof SessionPullsProjectSchema>;

export const SessionPullsSchema = v.object({
  pulls: v.array(SessionPullRowSchema),
  projects: v.array(SessionPullsProjectSchema),
});

export type SessionPulls = v.InferOutput<typeof SessionPullsSchema>;
