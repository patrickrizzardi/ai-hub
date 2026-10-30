import type { Optional } from '../utils/Optional';
import * as v from 'valibot';
import { normalizeMarkdown } from '../utils/libraryText';
import { claudeEffort, claudeModel, claudeTools, hubTools } from './Claude';
import { ContextBreakdownSchema } from './ContextBreakdown';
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
  // tokens of the definition and of the SDK's tools' schemas (the hub's own tools are counted by
  // the context breakdown); null until measured, and again after either changes (migration 16)
  definitionTokens: v.nullable(v.number()),
  toolsTokens: v.nullable(v.number()),
  createdAt: v.date(),
  updatedAt: v.date(),
});

// A set of tools stored as one canonical list (no duplicates, alphabetical), so the same set is
// always the same value: the database compares it to decide whether the tool count is stale. The
// SDK's tools and the hub's own (hubTools) share the list, though a hub tool listed here is never
// served: the agent's org chart lines alone grant those (server/modules/org/reach.ts).
const AgentToolsSchema = v.pipe(
  v.array(v.picklist([...claudeTools, ...hubTools])),
  // plain string order, not localeCompare: the canonical list must not depend on the locale
  v.transform((tools) => [...new Set(tools)].sort((a, b) => (a < b ? -1 : 1))),
);

// The ids of the rules, runbooks or projects an agent uses: a set, stored as one canonical list
// (unique, ascending). The ids must be the caller's own; the module checks that against the database.
const IdListSchema = v.pipe(
  v.array(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
  v.maxLength(500),
  v.transform((ids) => [...new Set(ids)].sort((a, b) => a - b)),
);

// What a user submits when creating an agent; the output is what gets stored. `definition` is the
// agent's own system prompt and may be empty; like a rule's content it is stored as it is injected.
// The rules, runbooks and projects an agent uses are part of the agent, so they travel in the same
// body. A project attached here is the agent's permission to be launched in it: an agent can only
// ever work in a project on this list.
export const AgentInputSchema = v.object({
  name: LibraryNameSchema,
  definition: v.pipe(v.string(), v.transform(normalizeMarkdown)),
  defaultModel: v.enum(claudeModel),
  defaultEffort: v.enum(claudeEffort),
  tools: v.optional(AgentToolsSchema, []),
  ruleIds: v.optional(IdListSchema, []),
  runbookIds: v.optional(IdListSchema, []),
  projectIds: v.optional(IdListSchema, []),
});

// An update replaces the agent's whole set of rules, runbooks and projects, so all three lists are
// required: a client that leaves one out would otherwise clear it without meaning to.
export const AgentUpdateSchema = v.object({
  ...AgentInputSchema.entries,
  ruleIds: IdListSchema,
  runbookIds: IdListSchema,
  projectIds: IdListSchema,
});

export type AgentInput = v.InferOutput<typeof AgentInputSchema>;

export type AgentAttributes = v.InferOutput<typeof AgentSchema>;

// An agent as the API returns it: the row plus the ids of the rules, runbooks and projects it uses.
export const AgentViewSchema = v.object({
  ...AgentSchema.entries,
  ruleIds: v.array(v.number()),
  runbookIds: v.array(v.number()),
  projectIds: v.array(v.number()),
});

export type AgentView = v.InferOutput<typeof AgentViewSchema>;

// One agent as its own GET returns it: the view plus what the agent sends the model before the
// conversation starts, and the hub tools its org chart lines grant it (read-only: a hub tool named
// in `tools` grants nothing). Computed on each read and never stored, so the list endpoint leaves
// them out.
export const AgentDetailSchema = v.object({
  ...AgentViewSchema.entries,
  contextBreakdown: ContextBreakdownSchema,
  grantedHubTools: v.array(v.picklist(hubTools)),
});

export type AgentDetail = v.InferOutput<typeof AgentDetailSchema>;

// Just enough of an agent to name it, as in "this rule is used by these agents".
export const AgentSummarySchema = v.pick(AgentSchema, ['id', 'name']);

export type AgentSummary = v.InferOutput<typeof AgentSummarySchema>;

export type AgentCreationAttributes = Optional<
  AgentAttributes,
  'id' | 'tools' | 'definitionTokens' | 'toolsTokens' | 'createdAt' | 'updatedAt'
>;
