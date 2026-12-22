import type { Optional } from '../utils/Optional';
import * as v from 'valibot';
import { IdListSchema } from './IdList';
import {
  ItemProjectSchema,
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
 * nothing up front, the full content once the agent touches a file matching one of `globs`: GLOB
 * fires when the agent reads, edits or writes a file with the Read, Edit and Write tools, or names
 * an existing file in a Bash command. Bash is matched on the words of the command, so a file
 * reached through a wildcard, a variable or a `cd` does not fire it. RELEVANCE: nothing up front;
 * on each user message, before the message is sent, the hub has a model read the rule's name and description (never its content) next to the message, and sends
 * the full content, once per session, with a message the model judges it applies to. The agent
 * does nothing to get it. The description is all the model has to go on besides the name, so it
 * has to say WHEN the rule applies, not what it says. The pick is a judgement and can miss: a rule
 * that must never be missed is an ALWAYS rule (or a GLOB rule when files decide it).
 *
 * UI, when it is built: for a RELEVANCE rule label the `description` field "Situational guidance"
 * (the stored field stays `description`; ALWAYS and GLOB rules keep it as a plain description) and
 * put a tooltip on it with this text and example:
 *
 *   Describe the situations where this rule applies, not what it says. Start with "Applies when"
 *   and name the concrete things someone would be asking for.
 *   Good: Applies when writing any code that handles logins, passwords, sessions, user input,
 *         uploads, secrets or database access
 *   Weak: Security first programming
 *
 * Why the weak one fails: a title names a topic, not a situation, so the model has to guess which
 * requests it covers; with situational descriptions it picked every required rule in the tests
 * (`git log --grep=situational`).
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
  // null for a global rule; else the one project it belongs to (LibraryItem.ts ItemProjectSchema)
  projectId: v.nullable(v.number()),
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

// What a user submits when saving a rule; the output is what gets stored. A rule's roles travel in
// the same body: the agents that have one of them get the rule.
export const RuleInputSchema = v.object({
  name: LibraryNameSchema,
  description: LibraryDescriptionSchema,
  content: LibraryContentSchema,
  trigger: RuleTriggerSchema,
  roleIds: v.optional(IdListSchema, []),
  // left out, a global rule; a project item takes no roles
  projectId: v.optional(ItemProjectSchema, null),
});

// An update replaces the rule's whole set of roles, so the list is required: a client that leaves
// it out would otherwise clear the roles without meaning to.
export const RuleUpdateSchema = v.object({
  ...RuleInputSchema.entries,
  roleIds: IdListSchema,
  // left out, the rule keeps its project (or stays global); null makes it global
  projectId: v.optional(ItemProjectSchema),
});

export type RuleInput = v.InferOutput<typeof RuleInputSchema>;

// A rule as the API returns it: the row (its projectId included), the ids of its roles, and
// `agentCount`, how many agents get it (by hand, or through a shared role they have not excluded:
// ItemAgents.ts), worked out on the server so a list never counts agents itself. A project rule
// has no roles, and its agentCount is the number of agents attached to its project, the agents
// whose sessions there it reaches.
export const RuleViewSchema = v.object({
  ...RuleSchema.entries,
  roleIds: v.array(v.number()),
  agentCount: v.number(),
});

export type RuleView = v.InferOutput<typeof RuleViewSchema>;

export type RuleAttributes = v.InferOutput<typeof RuleSchema>;

export type RuleCreationAttributes = Optional<
  RuleAttributes,
  'id' | 'projectId' | 'headerTokens' | 'contentTokens' | 'createdAt' | 'updatedAt'
>;
