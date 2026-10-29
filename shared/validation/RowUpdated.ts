import * as v from 'valibot';
import { AgentListViewSchema } from './Agent';
import { ProjectSchema } from './Project';
import { RoleSchema } from './Role';
import { RuleViewSchema } from './Rule';
import { RunbookViewSchema } from './Runbook';

/*
 * `rowUpdated`: a library row changed on the server after the response that saved it, sent on the
 * user's socket (not tied to a session). It is how a token count measured seconds after a save
 * reaches the client, and how a project's clone, which runs after the request that created it,
 * reports its end. `kind` names the resource and `row` is the whole row as the matching REST
 * answer returns it (an agent's list shape, with its status, without the detail's breakdown and groups), for the
 * client to swap into its state. Dates are ISO strings on the wire, as in the REST answers.
 */
export const RowUpdatedMessageSchema = v.variant('kind', [
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('agent'), row: AgentListViewSchema }),
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('rule'), row: RuleViewSchema }),
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('runbook'), row: RunbookViewSchema }),
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('role'), row: RoleSchema }),
  // a project whose clone finished, or failed (status and failure say which)
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('project'), row: ProjectSchema }),
]);

export type RowUpdatedMessage = v.InferOutput<typeof RowUpdatedMessageSchema>;
