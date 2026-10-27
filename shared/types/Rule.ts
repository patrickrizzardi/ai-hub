import type { Optional } from 'sequelize';
import * as v from 'valibot';

export const triggerBy = {
  GLOB: 'GLOB',
  RELEVANCE: 'RELEVANCE',
} as const;

export const RuleSchema = v.object({
  id: v.number(),
  userId: v.number(),
  content: v.string(),
  trigger: v.object({
    by: v.enum(triggerBy),
  }),
  createdAt: v.date(),
  updatedAt: v.date(),
});

export type RuleAttributes = v.InferOutput<typeof RuleSchema>;

export type RuleCreationAttributes = Optional<RuleAttributes, 'id' | 'createdAt' | 'updatedAt'>;
