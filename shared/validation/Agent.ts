import type { Optional } from '../utils/Optional';
import * as v from 'valibot';
import { normalizeMarkdown } from '../utils/libraryText';
import { claudeEffort, claudeModel, claudeTools } from './Claude';
import { LibraryNameSchema } from './LibraryItem';

// An agent's rules, runbooks and projects are join tables (AgentRule, AgentRunbook, AgentProject),
// so each link carries a foreign key.
export const AgentSchema = v.object({
  id: v.number(),
  userId: v.number(),
  name: v.string(),
  definition: v.string(),
  defaultModel: v.enum(claudeModel),
  defaultEffort: v.enum(claudeEffort),
  tools: v.array(v.string()),
  // tokens of the definition and of the tools' schemas; null until measured, and again after
  // either changes (migration 16)
  definitionTokens: v.nullable(v.number()),
  toolsTokens: v.nullable(v.number()),
  createdAt: v.date(),
  updatedAt: v.date(),
});

// A set of tools stored as one canonical list (no duplicates, alphabetical), so the same set is
// always the same value: the database compares it to decide whether the tool count is stale.
const AgentToolsSchema = v.pipe(
  v.array(v.picklist(claudeTools)),
  // plain string order, not localeCompare: the canonical list must not depend on the locale
  v.transform((tools) => [...new Set(tools)].sort((a, b) => (a < b ? -1 : 1))),
);

// What a user submits when saving an agent; the output is what gets stored. `definition` is the
// agent's own system prompt and may be empty; like a rule's content it is stored as it is injected.
export const AgentInputSchema = v.object({
  name: LibraryNameSchema,
  definition: v.pipe(v.string(), v.transform(normalizeMarkdown)),
  defaultModel: v.enum(claudeModel),
  defaultEffort: v.enum(claudeEffort),
  tools: v.optional(AgentToolsSchema, []),
});

export type AgentInput = v.InferOutput<typeof AgentInputSchema>;

export type AgentAttributes = v.InferOutput<typeof AgentSchema>;

export type AgentCreationAttributes = Optional<
  AgentAttributes,
  'id' | 'tools' | 'definitionTokens' | 'toolsTokens' | 'createdAt' | 'updatedAt'
>;
