import * as v from 'valibot';
import { AgentSummarySchema } from './Agent';
import { RuleRefSchema, RunbookRefSchema, TokenTotalsSchema } from './AgentLibrary';
import { IdSchema } from './IdList';
import { RoleSummarySchema } from './Role';

/*
 * What a role change does, shown before it is made. Both answers are computed on the current rows
 * and write nothing.
 */

// Deleting a role: for each agent that has it, what the agent would stop getting. An item stays
// when the agent has another role that brings it in, or attached it by hand, and an item the
// agent already excludes is not lost (it was not there). `delta` is the change in the agent's
// tokens (negative). An agent that would lose nothing is left out.
export const RoleDeleteImpactSchema = v.object({
  role: RoleSummarySchema,
  agents: v.array(
    v.object({
      agent: AgentSummarySchema,
      lostRules: v.array(RuleRefSchema),
      lostRunbooks: v.array(RunbookRefSchema),
      delta: TokenTotalsSchema,
    }),
  ),
});

export type RoleDeleteImpact = v.InferOutput<typeof RoleDeleteImpactSchema>;

// Adding a role to a rule or a runbook, asked as the query of GET /roles/:id/join-preview. `itemId`
// is absent for an item not saved yet, which has no token count: every `delta` then reads zero and
// incomplete.
export const RoleJoinQuerySchema = v.object({
  itemKind: v.picklist(['rule', 'runbook']),
  itemId: v.optional(v.pipe(v.string(), v.transform(Number), IdSchema)),
});

export type RoleJoinQuery = v.InferOutput<typeof RoleJoinQuerySchema>;

// The agents the role would join to the item, and what the item adds to each (positive). An agent
// that already gets the item, by another role or by hand, or that excludes it, is not listed.
export const RoleJoinPreviewSchema = v.object({
  role: RoleSummarySchema,
  agents: v.array(v.object({ agent: AgentSummarySchema, delta: TokenTotalsSchema })),
});

export type RoleJoinPreview = v.InferOutput<typeof RoleJoinPreviewSchema>;
