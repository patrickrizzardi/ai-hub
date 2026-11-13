import * as v from 'valibot';
import { taskStatuses } from './Board';

/*
 * A server grant: the user's permission for one of their agents to use one of their servers
 * (server/modules/hostAccess/serverGrants.ts; migration 101). Only the user sets one, through the
 * REST routes of the agent's Tools tab. The level decides the tools: any active grant gives
 * server_list and server_observe, an 'admin' one adds server_run (Claude.ts serverTools). It lasts
 * until a time (hours), until a card or a plan is done or cancelled, or until revoked (standing).
 */

export const serverGrantLevels = ['observe', 'admin'] as const;

export type ServerGrantLevel = (typeof serverGrantLevels)[number];

export const serverGrantUntil = ['hours', 'card', 'plan', 'standing'] as const;

export type ServerGrantUntil = (typeof serverGrantUntil)[number];

// The longest an hours grant may run; a longer need is a standing grant, which is shown as such.
export const MAX_GRANT_HOURS = 720;

// safeInteger: an id past 2^53 would lose digits, and one past BIGINT would be a database error (500)
const ServerIdSchema = v.pipe(v.number(), v.safeInteger(), v.minValue(1));

const levelEntry = v.optional(v.picklist(serverGrantLevels), 'observe');

/*
 * What the user submits to grant access. `level` is left out for the default, 'observe'. The kind
 * of `until` names the one field it needs: `hours` for 'hours', `taskId` for 'card', `planId` for
 * 'plan' and none for 'standing'; a field another kind needs is refused, not ignored.
 */
export const ServerGrantInputSchema = v.variant('until', [
  v.strictObject({
    serverId: ServerIdSchema,
    level: levelEntry,
    until: v.literal('hours'),
    hours: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_GRANT_HOURS)),
  }),
  v.strictObject({
    serverId: ServerIdSchema,
    level: levelEntry,
    until: v.literal('card'),
    taskId: ServerIdSchema,
  }),
  v.strictObject({
    serverId: ServerIdSchema,
    level: levelEntry,
    until: v.literal('plan'),
    planId: ServerIdSchema,
  }),
  v.strictObject({ serverId: ServerIdSchema, level: levelEntry, until: v.literal('standing') }),
]);

export type ServerGrantInput = v.InferOutput<typeof ServerGrantInputSchema>;

// The one-call switch between observe and admin; the timer stays as it is.
export const ServerGrantLevelPatchSchema = v.strictObject({ level: v.picklist(serverGrantLevels) });

/*
 * Whether a grant lets the agent act now: 'active', or why not. 'revoked' is the user's revoke,
 * 'expired' an hours grant past its date, 'ended' a grant whose card or plan is done or cancelled.
 */
export const serverGrantStatuses = ['active', 'revoked', 'expired', 'ended'] as const;

export type ServerGrantStatus = (typeof serverGrantStatuses)[number];

export const ServerGrantViewSchema = v.object({
  id: v.number(),
  agentId: v.number(),
  serverId: v.number(),
  level: v.picklist(serverGrantLevels),
  until: v.picklist(serverGrantUntil),
  // ISO times; expiresAt only for 'hours', revokedAt only once revoked
  expiresAt: v.nullable(v.string()),
  taskId: v.nullable(v.number()),
  planId: v.nullable(v.number()),
  createdAt: v.string(),
  revokedAt: v.nullable(v.string()),
  status: v.picklist(serverGrantStatuses),
  // the card's or plan's status when `until` is 'card' or 'plan', for the user's list
  tiedStatus: v.nullable(v.picklist(taskStatuses)),
  // why the grant is not active, naming when it ended, or null while active
  inactiveReason: v.nullable(v.string()),
});

export type ServerGrantView = v.InferOutput<typeof ServerGrantViewSchema>;
