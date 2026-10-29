import * as v from 'valibot';
import { RoleSummarySchema } from './Role';
import { triggerBy } from './Rule';

/*
 * Why each rule and runbook is (or is not) in an agent, as the agent's GET returns it, so a client
 * renders the Rules and Runbooks tabs from this and never works out role membership itself.
 *
 * The agent's roles are ordered by name, ignoring case. An item the agent's roles bring in appears
 * once, in the group of the first of those roles that has it, with the others in `alsoRoleIds`, and
 * counts once in every total.
 *
 * Each tab is a list of groups, already in the order shown:
 *  - `via`: one group for each of the agent's roles, in role order, empty ones included. Its items
 *    are the ones that role brings in. An item the agent also attached by hand stays here, with
 *    `byHand` true; an item the agent excluded stays here too, with `excluded` true.
 *  - `hand`: the items attached by hand that no role of the agent brings in.
 *  - `available`: everything else the user has, none of it in the agent. One group for each role
 *    (any of the user's roles; an item sits under the first of its own roles by name, the rest in
 *    `alsoRoleIds`), then, last, the group of items with no role (`role` null).
 * Items are by name, ignoring case, within a group.
 */

// A rule or runbook by name with the tokens it costs, as the previews and the role impact list it.
// `tokens` is the stored count of what the agent gets: a rule's content, a runbook's header. It is
// sent up front for an ALWAYS rule and for every runbook, and only when triggered for a GLOB or
// RELEVANCE rule (the context breakdown counts the same way); null while not yet measured.
export const RunbookRefSchema = v.object({
  id: v.number(),
  name: v.string(),
  tokens: v.nullable(v.number()),
});

export const RuleRefSchema = v.object({
  ...RunbookRefSchema.entries,
  trigger: v.enum(triggerBy),
});

export type RunbookRef = v.InferOutput<typeof RunbookRefSchema>;
export type RuleRef = v.InferOutput<typeof RuleRefSchema>;

// What the agent sends because of some items: `upFront` before the first message, `onDemand` what
// GLOB and RELEVANCE rules add when they fire (so zero for runbooks). `complete` is false while any
// item in the sum is unmeasured: both figures are then lower bounds. As a change (a delta) the
// figures are negative when the agent loses tokens.
export const TokenTotalsSchema = v.object({
  upFront: v.number(),
  onDemand: v.number(),
  complete: v.boolean(),
});

export type TokenTotals = v.InferOutput<typeof TokenTotalsSchema>;

// The state of one item for one agent. `attached` is whether the agent gets it: brought in by a
// role and not excluded, or attached by hand. `excluded` and `byHand` are never both true.
const itemStateEntries = {
  description: v.string(),
  attached: v.boolean(),
  byHand: v.boolean(),
  excluded: v.boolean(),
  alsoRoleIds: v.array(v.number()),
};

export const AgentRuleItemSchema = v.object({ ...RuleRefSchema.entries, ...itemStateEntries });
export const AgentRunbookItemSchema = v.object({
  ...RunbookRefSchema.entries,
  ...itemStateEntries,
});

const groupEntries = {
  kind: v.picklist(['via', 'hand', 'available']),
  // the role of a `via` group; of an `available` group, the role its items sit under, null for
  // the items with none; always null for `hand`
  role: v.nullable(RoleSummarySchema),
};

export const AgentRuleGroupSchema = v.object({
  ...groupEntries,
  items: v.array(AgentRuleItemSchema),
});
export const AgentRunbookGroupSchema = v.object({
  ...groupEntries,
  items: v.array(AgentRunbookItemSchema),
});

// One tab: its groups and the totals of what is attached (each item once).
export const AgentRuleSectionSchema = v.object({
  groups: v.array(AgentRuleGroupSchema),
  attachedCount: v.number(),
  totals: TokenTotalsSchema,
});
export const AgentRunbookSectionSchema = v.object({
  groups: v.array(AgentRunbookGroupSchema),
  attachedCount: v.number(),
  totals: TokenTotalsSchema,
});

export type AgentRuleItem = v.InferOutput<typeof AgentRuleItemSchema>;
export type AgentRunbookItem = v.InferOutput<typeof AgentRunbookItemSchema>;
export type AgentRuleGroup = v.InferOutput<typeof AgentRuleGroupSchema>;
export type AgentRunbookGroup = v.InferOutput<typeof AgentRunbookGroupSchema>;
export type AgentRuleSection = v.InferOutput<typeof AgentRuleSectionSchema>;
export type AgentRunbookSection = v.InferOutput<typeof AgentRunbookSectionSchema>;
