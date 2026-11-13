import * as v from 'valibot';
import { objectMessage } from './Secret';

/*
 * Per-agent SSH access (server/modules/hostAccess/sshAccess.ts, migration 105): what lets an agent
 * have the `ssh` hub tool (server/modules/claude/tools/ssh.ts). Everything here is the signed-in
 * user's own; another user's agent answers 404 as one that does not exist.
 *
 * Two kinds of grant, at most one live of each per agent:
 *   base   the Tools tab's tick and timer (the routes below)
 *   layer  an approved access request, which sits over the base for its own time (nothing writes
 *          one through these routes)
 * A row is live while it is not revoked and its time (expiresAt, null for no limit) has not
 * passed. The agent's effective access, worked out again on every call, is the live layer, else
 * the live base, else none. A row that has ended, by a revoke, a replace or its time, never lives
 * again: when a layer ends the agent is back on its base (if the base is still live), and revoking
 * the base while a layer runs ends the base for good: the layer runs to its own end and then
 * there is no access. Nothing relies on a timer: clients compare expiresAt with their clock.
 *
 * GET    /api/v1/agents/:id/ssh-access        SshAccessState: the live base and the live layer,
 *                                             each null when there is none
 * PUT    /api/v1/agents/:id/ssh-access        SshAccessPut -> the new live base SshAccess; a live
 *                                             base is replaced (ended)
 * DELETE /api/v1/agents/:id/ssh-access        the revoked base SshAccess; 404 when there is no
 *                                             live base
 * DELETE /api/v1/agents/:id/ssh-access/layer  the revoked layer SshAccess; 404 when there is none
 * 400 for a bad body, naming the field in `issues` (path `hours`).
 *
 * A grant that is made, replaced or revoked reaches the user's open clients as a rowUpdated message
 * of kind sshAccess carrying the SshAccess row (RowUpdated.ts), the ended row first and the new one
 * after when a grant replaces another. A row that arrives revoked empties the slot of its kind; one
 * that arrives live fills it. Times are ISO text, as in JSON.
 */

export const sshAccessKinds = ['base', 'layer'] as const;
export type SshAccessKind = (typeof sshAccessKinds)[number];

export const SSH_ACCESS_MIN_HOURS = 1;
export const SSH_ACCESS_MAX_HOURS = 720;

// PUT /api/v1/agents/:id/ssh-access. `hours` is required: a whole number of hours from 1 to 720,
// or null for no time limit.
export const SshAccessPutSchema = v.strictObject(
  {
    hours: v.nullable(
      v.pipe(
        v.number('Must be a number of hours, or null for no limit'),
        v.integer('Must be a whole number of hours'),
        v.minValue(
          SSH_ACCESS_MIN_HOURS,
          `Must be from ${SSH_ACCESS_MIN_HOURS} to ${SSH_ACCESS_MAX_HOURS}`,
        ),
        v.maxValue(
          SSH_ACCESS_MAX_HOURS,
          `Must be from ${SSH_ACCESS_MIN_HOURS} to ${SSH_ACCESS_MAX_HOURS}`,
        ),
      ),
    ),
  },
  objectMessage,
);
export type SshAccessPut = v.InferOutput<typeof SshAccessPutSchema>;

export const SshAccessViewSchema = v.object({
  id: v.number(),
  agentId: v.number(),
  kind: v.picklist(sshAccessKinds),
  // null: no time limit
  expiresAt: v.nullable(v.string()),
  createdAt: v.string(),
  // null while the row has not been revoked or replaced
  revokedAt: v.nullable(v.string()),
});
export type SshAccessView = v.InferOutput<typeof SshAccessViewSchema>;

export const SshAccessStateSchema = v.object({
  base: v.nullable(SshAccessViewSchema),
  layer: v.nullable(SshAccessViewSchema),
});
export type SshAccessState = v.InferOutput<typeof SshAccessStateSchema>;
