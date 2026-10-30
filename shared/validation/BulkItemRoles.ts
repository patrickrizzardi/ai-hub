import * as v from 'valibot';
import { AgentSummarySchema } from './Agent';
import { TokenTotalsSchema } from './AgentLibrary';
import { StagedIdsSchema } from './BulkAgent';
import { IdListSchema } from './IdList';
import { RoleSummarySchema } from './Role';

/*
 * Bulk edit of rules or runbooks, for their roles only: one request that adds roles to and
 * removes roles from N rules (PUT /rules/bulk) or N runbooks (PUT /runbooks/bulk), applied to all
 * of them or none, in one transaction. A rule's or runbook's content, trigger, name and
 * description differ per item and have no field here; they are edited one item at a time.
 *
 * The kind is the path, so one body serves both. A role already on an item (added) or already off
 * it (removed) does nothing to it, so the same request twice leaves the same items. An unknown or
 * foreign item or role id fails the whole request with 404 before anything is written.
 */
export const BulkItemRolesRequestSchema = v.object({
  ids: v.pipe(
    IdListSchema,
    v.minLength(1, 'Select at least one item'),
    v.maxLength(100, 'Select at most 100 items at a time'),
  ),
  roles: v.pipe(
    StagedIdsSchema,
    v.check((staged) => staged.add.length + staged.remove.length > 0, 'Stage at least one change'),
  ),
});

export type BulkItemRolesRequest = v.InferOutput<typeof BulkItemRolesRequestSchema>;

/*
 * What "Review and save" shows, for the same body as the save: per selected item, each role that
 * actually changes on it and the agents that change with it. For a `gain` those are the agents
 * that have the role and do not get the item yet (not by another role, by hand, or through an
 * exclusion), each with the tokens the item adds (positive); for a `lose` the agents that have
 * the role and no longer get the item, with the tokens it takes away (negative). An agent can be
 * listed under two roles of one item. An item the request does not change is listed with no
 * entries.
 */
export const BulkItemRolesPreviewSchema = v.object({
  items: v.array(
    v.object({
      item: v.object({ id: v.number(), name: v.string() }),
      changes: v.array(
        v.object({
          change: v.picklist(['gain', 'lose']),
          role: RoleSummarySchema,
          agents: v.array(v.object({ agent: AgentSummarySchema, delta: TokenTotalsSchema })),
        }),
      ),
    }),
  ),
});

export type BulkItemRolesPreview = v.InferOutput<typeof BulkItemRolesPreviewSchema>;
