import * as v from 'valibot';
import { AgentListViewSchema, AgentSummarySchema, AgentToolsSchema } from './Agent';
import { RuleRefSchema, RunbookRefSchema, TokenTotalsSchema } from './AgentLibrary';
import { claudeEffort, claudeModel } from './Claude';
import { IdListSchema, overlaps } from './IdList';
import { RoleSummarySchema } from './Role';

/*
 * Bulk edit of agents: one request staged on N agents and applied to all of them or none, in one
 * transaction. The body carries the changes, not agent bodies, so an agent's other fields are
 * never overwritten with a stale copy. What differs per agent (the definition and name) cannot be
 * bulk-edited and has no field here.
 *
 * A change that is already true of an agent (adding a role it has, detaching a rule it lacks) does
 * nothing to it, so the same request twice leaves the same agents. An unknown or foreign agent,
 * role, rule, runbook or project id fails the whole request with 404.
 */

// Items added to and removed from each selected agent's set; an id cannot be on both sides.
export const StagedIdsSchema = v.pipe(
  v.object({ add: v.optional(IdListSchema, []), remove: v.optional(IdListSchema, []) }),
  v.forward(
    v.partialCheck(
      [['add'], ['remove']],
      (staged) => !overlaps(staged.add, staged.remove),
      'Cannot add and remove the same item',
    ),
    ['remove'],
  ),
);

const stagedTools = v.pipe(
  v.object({ add: v.optional(AgentToolsSchema, []), remove: v.optional(AgentToolsSchema, []) }),
  v.forward(
    v.partialCheck(
      [['add'], ['remove']],
      (staged) => !overlaps(staged.add, staged.remove),
      'Cannot add and remove the same tool',
    ),
    ['remove'],
  ),
);

const isStaged = (staged: {
  add: ReadonlyArray<unknown>;
  remove: ReadonlyArray<unknown>;
}): boolean => staged.add.length > 0 || staged.remove.length > 0;

/*
 * The staged changes. A field left out keeps each agent's own value ("Keep"); `defaultModel` and
 * `defaultEffort` set the value on every selected agent.
 *
 *  roles      added or removed from each agent's roles.
 *  rules,     `add` attaches by hand, and lifts the agent's exclusion of the item if it has one.
 *  runbooks   `remove` is the single-agent "untick": it detaches the item by hand, and where the
 *             agent still gets it through a role (after this request's role changes) it excludes
 *             it from that agent.
 *  tools, projects  added to or removed from each agent's list.
 */
export const BulkAgentChangesSchema = v.pipe(
  v.object({
    defaultModel: v.optional(v.enum(claudeModel)),
    defaultEffort: v.optional(v.enum(claudeEffort)),
    roles: v.optional(StagedIdsSchema),
    rules: v.optional(StagedIdsSchema),
    runbooks: v.optional(StagedIdsSchema),
    tools: v.optional(stagedTools),
    projects: v.optional(StagedIdsSchema),
  }),
  v.check(
    (changes) =>
      changes.defaultModel !== undefined ||
      changes.defaultEffort !== undefined ||
      [changes.roles, changes.rules, changes.runbooks, changes.tools, changes.projects].some(
        (staged) => staged !== undefined && isStaged(staged),
      ),
    'Stage at least one change',
  ),
);

// The body of both the save (PUT /agents/bulk) and the review (POST /agents/bulk/preview): the
// agents it applies to, 1 to 100 of them, and the changes.
export const BulkAgentRequestSchema = v.object({
  agentIds: v.pipe(IdListSchema, v.minLength(1, 'Select at least one agent'), v.maxLength(100)),
  changes: BulkAgentChangesSchema,
});

export type BulkAgentChanges = v.InferOutput<typeof BulkAgentChangesSchema>;
export type BulkAgentRequest = v.InferOutput<typeof BulkAgentRequestSchema>;

// What the save answers with: every selected agent as it is now, so a client swaps them into its
// state.
export const BulkAgentSaveResponseSchema = v.object({
  agents: v.array(AgentListViewSchema),
});

export type BulkAgentSaveResponse = v.InferOutput<typeof BulkAgentSaveResponseSchema>;

/*
 * One line of the review: something the agent gains or loses. A rule or runbook counts whether it
 * arrives by hand or through a role (`viaRole`, null for by hand, else the first role that brings
 * it); a role, project or tool is by name. Tool schema tokens are not part of the review.
 *
 * A rule or runbook the agent already gets through a role, and that `add` now also attaches by
 * hand, is `change: 'hand'` with `viaRole` the role it already comes through: nothing is gained
 * (no tokens change), but a hand link is written that outlives the role, so the review says so
 * rather than "No change".
 */
const gainOrLose = v.picklist(['gain', 'lose']);
const itemChange = v.picklist(['gain', 'lose', 'hand']);

export const BulkChangeEntrySchema = v.variant('kind', [
  v.object({
    kind: v.literal('rule'),
    change: itemChange,
    ...RuleRefSchema.entries,
    viaRole: v.nullable(RoleSummarySchema),
  }),
  v.object({
    kind: v.literal('runbook'),
    change: itemChange,
    ...RunbookRefSchema.entries,
    viaRole: v.nullable(RoleSummarySchema),
  }),
  v.object({ kind: v.literal('role'), change: gainOrLose, id: v.number(), name: v.string() }),
  v.object({ kind: v.literal('project'), change: gainOrLose, id: v.number(), name: v.string() }),
  v.object({ kind: v.literal('tool'), change: gainOrLose, name: v.string() }),
  // a model or effort that changes, as the values the agent has
  v.object({
    kind: v.literal('setting'),
    field: v.picklist(['defaultModel', 'defaultEffort']),
    from: v.string(),
    to: v.string(),
  }),
]);

export type BulkChangeEntry = v.InferOutput<typeof BulkChangeEntrySchema>;

// What "Review and save" shows, for the same body as the save: per selected agent what it gains,
// loses or changes, and the change in its tokens (rules and runbooks only). An agent the changes do
// not touch is listed with no entries.
export const BulkAgentPreviewSchema = v.object({
  agents: v.array(
    v.object({
      agent: AgentSummarySchema,
      changes: v.array(BulkChangeEntrySchema),
      delta: TokenTotalsSchema,
    }),
  ),
});

export type BulkAgentPreview = v.InferOutput<typeof BulkAgentPreviewSchema>;
