import type { Optional } from '../utils/Optional';
import * as v from 'valibot';

// Users type tags as a comma-separated list; each stored tag is one entry from it: non-empty, no
// commas, no surrounding whitespace, and unique per user ignoring case.
export const TagSchema = v.object({
  id: v.number(),
  userId: v.number(),
  name: v.pipe(
    v.string(),
    v.regex(
      /^[^,\s](?:[^,]*[^,\s])?$/,
      'A tag is non-empty, has no commas, and no surrounding spaces',
    ),
  ),
  createdAt: v.date(),
  updatedAt: v.date(),
});

export type TagAttributes = v.InferOutput<typeof TagSchema>;

export type TagCreationAttributes = Optional<TagAttributes, 'id' | 'createdAt' | 'updatedAt'>;
