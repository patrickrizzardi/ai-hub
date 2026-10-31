import type { Optional } from '../utils/Optional';
import * as v from 'valibot';

export const SessionMessageSchema = v.object({
  id: v.number(),
  sessionId: v.pipe(v.string(), v.uuid()),
  subpath: v.string(),
  uuid: v.nullable(v.string()),
  type: v.string(),
  payload: v.record(v.string(), v.unknown()),
  // the session that sent this message, for a user message another session sent; null otherwise
  fromSessionId: v.nullable(v.pipe(v.string(), v.uuid())),
  createdAt: v.date(),
});

export type SessionMessageAttributes = v.InferOutput<typeof SessionMessageSchema>;

export type SessionMessageCreationAttributes = Optional<
  SessionMessageAttributes,
  'id' | 'subpath' | 'uuid' | 'createdAt' | 'fromSessionId'
>;
