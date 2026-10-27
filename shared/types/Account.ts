import type { Optional } from 'sequelize';
import * as v from 'valibot';

export const claudeModel = {
  HAIKU: 'haiku',
  SONNET: 'sonnet',
  OPUS: 'opus',
  FABLE: 'fable',
} as const;

export const claudeEffort = {
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
  XHIGH: 'xhigh',
  MAX: 'max',
} as const;

export const AccountSchema = v.object({
  id: v.number(),
  userId: v.number(),
  token: v.string(),
  weeklyReset: v.date(),
  createdAt: v.date(),
  updatedAt: v.date(),
});

export type AccountAttributes = v.InferOutput<typeof AccountSchema>;

export type AccountCreationAttributes = Optional<
  AccountAttributes,
  'id' | 'createdAt' | 'updatedAt'
>;
