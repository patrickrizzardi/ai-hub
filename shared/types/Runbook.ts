import type { Optional } from 'sequelize';
import * as v from 'valibot';

export const RunbookSchema = v.object({
  id: v.number(),
  userId: v.number(),
  name: v.string(),
  description: v.string(),
  content: v.string(),
  createdAt: v.date(),
  updatedAt: v.date(),
});

export type RunbookAttributes = v.InferOutput<typeof RunbookSchema>;

export type RunbookCreationAttributes = Optional<
  RunbookAttributes,
  'id' | 'createdAt' | 'updatedAt'
>;
