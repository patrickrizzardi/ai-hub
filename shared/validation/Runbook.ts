import type { Optional } from '../utils/Optional';
import * as v from 'valibot';
import {
  LibraryContentSchema,
  LibraryDescriptionSchema,
  LibraryNameSchema,
} from './LibraryItem';

export const RunbookSchema = v.object({
  id: v.number(),
  userId: v.number(),
  name: v.string(),
  description: v.string(),
  content: v.string(),
  // tokens of the header (name and description) and of the full content; null until measured, and
  // again after the text changes (migration 16)
  headerTokens: v.nullable(v.number()),
  contentTokens: v.nullable(v.number()),
  createdAt: v.date(),
  updatedAt: v.date(),
});

// What a user submits when saving a runbook; the output is what gets stored.
export const RunbookInputSchema = v.object({
  name: LibraryNameSchema,
  description: LibraryDescriptionSchema,
  content: LibraryContentSchema,
});

export type RunbookInput = v.InferOutput<typeof RunbookInputSchema>;

export type RunbookAttributes =v.InferOutput<typeof RunbookSchema>;

export type RunbookCreationAttributes = Optional<
  RunbookAttributes,
  'id' | 'headerTokens' | 'contentTokens' | 'createdAt' | 'updatedAt'
>;
