import type { Optional } from '../utils/Optional';
import * as v from 'valibot';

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
