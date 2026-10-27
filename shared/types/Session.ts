import type { Optional } from 'sequelize';
import * as v from 'valibot';

export const SessionSchema = v.object({
  id: v.pipe(v.string(), v.uuid()),
  accountId: v.number(),
  title: v.nullable(v.string()),
  createdAt: v.date(),
  updatedAt: v.date(),
});

export type SessionAttributes = v.InferOutput<typeof SessionSchema>;

export type SessionCreationAttributes = Optional<
  SessionAttributes,
  'title' | 'createdAt' | 'updatedAt'
>;
