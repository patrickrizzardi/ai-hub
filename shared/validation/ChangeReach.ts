import * as v from 'valibot';
import { ItemAgentSchema } from './ItemAgents';

/*
 * Who a pending rule or runbook change reaches, as GET /library-changes/:id/reach answers, so the
 * Inbox can say who gains, loses or keeps the item without resolving roles and projects itself.
 * Both lists are the Library's "Used by" list (ItemAgents.ts), by agent name: `before` for the item
 * as it is now, null for a create (it has no agents yet), `after` for the item as the request
 * would leave it, whatever the request's status.
 */
export const ChangeReachSchema = v.object({
  before: v.nullable(v.array(ItemAgentSchema)),
  after: v.array(ItemAgentSchema),
});

export type ChangeReach = v.InferOutput<typeof ChangeReachSchema>;
