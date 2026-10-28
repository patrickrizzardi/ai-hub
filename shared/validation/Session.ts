import type { Optional } from '../utils/Optional';
import * as v from 'valibot';

export const SessionSchema = v.object({
  id: v.pipe(v.string(), v.uuid()),
  accountId: v.number(),
  title: v.nullable(v.string()),
  // Context fill after the latest response: tokens in use, and the model's window size.
  contextTokens: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
  contextWindow: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
  createdAt: v.date(),
  updatedAt: v.date(),
});

export type SessionAttributes = v.InferOutput<typeof SessionSchema>;

export type SessionCreationAttributes = Optional<
  SessionAttributes,
  'title' | 'contextTokens' | 'contextWindow' | 'createdAt' | 'updatedAt'
>;
