import type { Optional } from '../utils/Optional';
import * as v from 'valibot';

export const SessionSchema = v.object({
  id: v.pipe(v.string(), v.uuid()),
  accountId: v.number(),
  // Who the session belongs to, the agent it runs and the one project it runs in (migration 17).
  // Null on sessions from before them, and agentId or projectId once that agent or project is
  // deleted; a session missing any of the three cannot be resumed.
  userId: v.nullable(v.number()),
  agentId: v.nullable(v.number()),
  projectId: v.nullable(v.number()),
  title: v.nullable(v.string()),
  // The session whose agent dispatched this one through the hub's dispatch tool (migration 23);
  // null for a session the user started, and once that session is deleted.
  parentSessionId: v.nullable(v.pipe(v.string(), v.uuid())),
  // Context fill after the latest response: tokens in use, and the model's window size.
  contextTokens: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
  contextWindow: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
  createdAt: v.date(),
  updatedAt: v.date(),
});

export type SessionAttributes = v.InferOutput<typeof SessionSchema>;

export type SessionCreationAttributes = Optional<
  SessionAttributes,
  | 'userId'
  | 'agentId'
  | 'projectId'
  | 'title'
  | 'parentSessionId'
  | 'contextTokens'
  | 'contextWindow'
  | 'createdAt'
  | 'updatedAt'
>;

// What the sessions endpoints answer with: the account and the owner stay on the server.
export type SessionView = Omit<SessionAttributes, 'accountId' | 'userId'>;
