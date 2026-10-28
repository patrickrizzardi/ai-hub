import type { Optional } from '../utils/Optional';
import * as v from 'valibot';
import {
  LibraryContentSchema,
  LibraryDescriptionSchema,
  LibraryNameSchema,
} from './LibraryItem';

export const triggerBy = {
  ALWAYS: 'ALWAYS',
  GLOB: 'GLOB',
  RELEVANCE: 'RELEVANCE',
} as const;

/*
 * When a rule reaches the agent. ALWAYS: the full content is in the prompt from the start. GLOB:
 * nothing up front, the full content once the agent touches a file matching one of `globs`.
 * RELEVANCE: decided by relevance to the task; the mechanism (vector match, or header up front
 * plus a load tool) is not chosen yet.
 */
export const RuleTriggerSchema = v.variant('by', [
  v.object({ by: v.literal(triggerBy.ALWAYS) }),
  v.object({
    by: v.literal(triggerBy.GLOB),
    globs: v.pipe(v.array(v.pipe(v.string(), v.minLength(1))), v.minLength(1)),
  }),
  v.object({ by: v.literal(triggerBy.RELEVANCE) }),
]);

export const RuleSchema = v.object({
  id: v.number(),
  userId: v.number(),
  name: v.string(),
  description: v.string(),
  content: v.string(),
  trigger: RuleTriggerSchema,
  // tokens of the header and of the full content; null until measured, and again after the text
  // changes (migration 16)
  headerTokens: v.nullable(v.number()),
  contentTokens: v.nullable(v.number()),
  createdAt: v.date(),
  updatedAt: v.date(),
});

// What a user submits when saving a rule; the output is what gets stored.
export const RuleInputSchema = v.object({
  name: LibraryNameSchema,
  description: LibraryDescriptionSchema,
  content: LibraryContentSchema,
  trigger: RuleTriggerSchema,
});

export type RuleInput = v.InferOutput<typeof RuleInputSchema>;

export type RuleAttributes =v.InferOutput<typeof RuleSchema>;

export type RuleCreationAttributes = Optional<
  RuleAttributes,
  'id' | 'headerTokens' | 'contentTokens' | 'createdAt' | 'updatedAt'
>;
