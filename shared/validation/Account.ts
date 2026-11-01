import type { Optional } from '../utils/Optional';
import * as v from 'valibot';
import { PlanLimitsSchema } from './PlanLimits';

export const AccountSchema = v.object({
  id: v.number(),
  userId: v.number(),
  token: v.string(),
  weeklyReset: v.date(),
  // the plan's usage windows as the CLI last reported them; null until a run has (migration 47)
  planLimits: v.nullable(PlanLimitsSchema),
  createdAt: v.date(),
  updatedAt: v.date(),
});

export type AccountAttributes = v.InferOutput<typeof AccountSchema>;

export type AccountCreationAttributes = Optional<
  AccountAttributes,
  'id' | 'planLimits' | 'createdAt' | 'updatedAt'
>;
