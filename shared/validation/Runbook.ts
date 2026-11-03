import type { Optional } from '../utils/Optional';
import * as v from 'valibot';
import { IdListSchema } from './IdList';
import {
  ItemProjectSchema,
  LibraryContentSchema,
  LibraryDescriptionSchema,
  LibraryNameSchema,
} from './LibraryItem';

export const RunbookSchema = v.object({
  id: v.number(),
  userId: v.number(),
  // null for a global runbook; else the one project it belongs to (LibraryItem.ts ItemProjectSchema)
  projectId: v.nullable(v.number()),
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

// What a user submits when saving a runbook; the output is what gets stored. A runbook's roles
// travel in the same body: the agents that have one of them get the runbook.
export const RunbookInputSchema = v.object({
  name: LibraryNameSchema,
  description: LibraryDescriptionSchema,
  content: LibraryContentSchema,
  roleIds: v.optional(IdListSchema, []),
  // left out, a global runbook; a project item takes no roles
  projectId: v.optional(ItemProjectSchema, null),
});

// An update replaces the runbook's whole set of roles, so the list is required (see
// RuleUpdateSchema).
export const RunbookUpdateSchema = v.object({
  ...RunbookInputSchema.entries,
  roleIds: IdListSchema,
  // left out, the runbook keeps its project (or stays global); null makes it global
  projectId: v.optional(ItemProjectSchema),
});

export type RunbookInput = v.InferOutput<typeof RunbookInputSchema>;

// A runbook as the API returns it: the row (its projectId included), the ids of its roles, and
// `agentCount`, how many agents get it (by hand, or through a shared role they have not excluded:
// ItemAgents.ts), worked out on the server so a list never counts agents itself. A project runbook
// has no roles, and its agentCount is the number of agents attached to its project.
export const RunbookViewSchema = v.object({
  ...RunbookSchema.entries,
  roleIds: v.array(v.number()),
  agentCount: v.number(),
});

export type RunbookView = v.InferOutput<typeof RunbookViewSchema>;

export type RunbookAttributes = v.InferOutput<typeof RunbookSchema>;

export type RunbookCreationAttributes = Optional<
  RunbookAttributes,
  'id' | 'projectId' | 'headerTokens' | 'contentTokens' | 'createdAt' | 'updatedAt'
>;
