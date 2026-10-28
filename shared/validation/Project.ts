import type { Optional } from '../utils/Optional';
import * as v from 'valibot';

// A project lives at a GitHub URL, a local workspace path, or both (a local clone); the database
// rejects one with neither. accountId is the Claude account it runs on: switchable, and set to
// null if that account is deleted.
export const ProjectSchema = v.object({
  id: v.number(),
  userId: v.number(),
  accountId: v.nullable(v.number()),
  name: v.string(),
  githubUrl: v.nullable(v.pipe(v.string(), v.url())),
  workspacePath: v.nullable(v.string()),
  createdAt: v.date(),
  updatedAt: v.date(),
});

export type ProjectAttributes = v.InferOutput<typeof ProjectSchema>;

export type ProjectCreationAttributes = Optional<
  ProjectAttributes,
  'id' | 'accountId' | 'githubUrl' | 'workspacePath' | 'createdAt' | 'updatedAt'
>;
