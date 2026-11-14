import * as v from 'valibot';
import { hostCommandLevels } from './HostCommand';
import type { HostCommandLevel } from './HostCommand';
import { objectMessage } from './Secret';

/*
 * Per-agent SSH access (server/modules/hostAccess/sshAccess.ts, migration 105): what lets an agent
 * have the `ssh_probe` and `ssh` hub tools (server/modules/claude/tools/sshProbe.ts, ssh.ts). Everything here is the signed-in
 * user's own; another user's agent answers 404 as one that does not exist.
 *
 * Every row has a level (migration 108): `observe` gives the agent ssh_probe only, which runs the hub's
 * fixed probes (server/modules/hostAccess/probes.ts) and no free command; `admin` gives ssh_probe and
 * the free `ssh` tool. A row that predates the level is admin. The level of the agent's effective row
 * (below) is read again on every call, so flipping it takes effect at once.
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
 * How long a grant lasts is its `until` (migration 109), one of four:
 *   { kind: 'hours', hours }   1 to 720 hours from the grant (expiresAt says when)
 *   { kind: 'none' }           no time limit
 *   { kind: 'task', taskId }   until that board card is done or cancelled
 *   { kind: 'plan', planId }   until that board plan is done or cancelled
 * The card or plan must be the user's own: another user's, and one that does not exist, answer 404.
 * One that is already done or cancelled answers 409 (the grant would end at once). The database
 * ends a grant of a card or plan in the same transaction that moves it to done or cancelled
 * (revokedAt set), so reopening it never restores the access: a new grant is needed. expiresAt is
 * null for every kind but hours.
 *
 * GET    /api/v1/agents/:id/ssh-access        SshAccessState: the live base and the live layer,
 *                                             each null when there is none, each with its level
 * PUT    /api/v1/agents/:id/ssh-access        SshAccessPut -> the new live base SshAccess; a live
 *                                             base is replaced (ended). `level` is required when
 *                                             there is no live base; left out it keeps the live
 *                                             base's level. Flipping the level is this one call
 *                                             (send the hours again, the timer restarts)
 * DELETE /api/v1/agents/:id/ssh-access        the revoked base SshAccess; 404 when there is no
 *                                             live base
 * DELETE /api/v1/agents/:id/ssh-access/layer  the revoked layer SshAccess; 404 when there is none
 * 400 for a bad body, naming the field in `issues` (path `until`, `until.hours`, `hours` or `level`).
 * 404 for a card or plan that is not the user's own; 409 for one that is done or cancelled.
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

// the same two words as the command log's levels (HostCommand.ts): a probe is logged at observe
export const sshAccessLevels = hostCommandLevels;
export type SshAccessLevel = HostCommandLevel;
export const LevelSchema = v.picklist(sshAccessLevels, 'Must be observe or admin');

// 1 to 720 whole hours; `notANumber` is what a value that is not a number is told
const hoursSchema = (notANumber: string): v.GenericSchema<number, number> =>
  v.pipe(
    v.number(notANumber),
    v.integer('Must be a whole number of hours'),
    v.minValue(
      SSH_ACCESS_MIN_HOURS,
      `Must be from ${SSH_ACCESS_MIN_HOURS} to ${SSH_ACCESS_MAX_HOURS}`,
    ),
    v.maxValue(
      SSH_ACCESS_MAX_HOURS,
      `Must be from ${SSH_ACCESS_MIN_HOURS} to ${SSH_ACCESS_MAX_HOURS}`,
    ),
  );

const BoardIdSchema = v.pipe(
  v.number('Must be a card or plan number'),
  v.integer('Must be a card or plan number'),
  v.minValue(1, 'Must be a card or plan number'),
);

export const sshAccessUntilKinds = ['hours', 'none', 'task', 'plan'] as const;
export type SshAccessUntilKind = (typeof sshAccessUntilKinds)[number];

// How long a grant or a request lasts (the header above): N hours, no limit, until one board card
// is done or cancelled, or until one board plan is.
export const SshUntilSchema = v.variant(
  'kind',
  [
    v.strictObject(
      { kind: v.literal('hours'), hours: hoursSchema('Must be a number of hours') },
      objectMessage,
    ),
    v.strictObject({ kind: v.literal('none') }, objectMessage),
    v.strictObject({ kind: v.literal('task'), taskId: BoardIdSchema }, objectMessage),
    v.strictObject({ kind: v.literal('plan'), planId: BoardIdSchema }, objectMessage),
  ],
  'Must be hours, none, task or plan',
);
export type SshUntil = v.InferOutput<typeof SshUntilSchema>;

// The older way to say it, taken where a caller has not moved to `until`: hours 1 to 720, or null
// for no limit.
export const untilOfHours = (hours: number | null): SshUntil =>
  hours === null ? { kind: 'none' } : { kind: 'hours', hours };

// The hours of an `until` that is a number of hours; null for every other kind.
export const hoursOfUntil = (until: SshUntil): number | null =>
  until.kind === 'hours' ? until.hours : null;

/*
 * The body of PUT /api/v1/agents/:id/ssh-access (and what a request tool is given): `until` (above)
 * and an optional `level`, which may be left out only when the agent has a live base, whose level
 * is then kept (the route answers a 400 naming `level` when there is none). The older `hours` (1
 * to 720, or null for no limit) is still taken in place of `until`; give exactly one of them. The
 * parsed value always carries `until`.
 */
export const SshAccessPutSchema = v.pipe(
  v.strictObject(
    {
      level: v.optional(LevelSchema),
      until: v.optional(SshUntilSchema),
      hours: v.optional(v.nullable(hoursSchema('Must be a number of hours, or null for no limit'))),
    },
    objectMessage,
  ),
  v.forward(
    v.check(
      ({ until, hours }) => (until === undefined) !== (hours === undefined),
      'Give until (or the older hours), not both and not neither',
    ),
    ['until'],
  ),
  v.transform(({ level, until, hours }) => ({
    ...(level === undefined ? {} : { level }),
    until: until ?? untilOfHours(hours ?? null),
  })),
);
// what a caller sends; the parsed value (SshAccessPutSchema's output) always has `until`
export type SshAccessPut = v.InferInput<typeof SshAccessPutSchema>;

export const SshAccessViewSchema = v.object({
  id: v.number(),
  agentId: v.number(),
  kind: v.picklist(sshAccessKinds),
  level: LevelSchema,
  until: SshUntilSchema,
  // when an `until` of hours ends; null for every other kind (no limit, a card, a plan)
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

/*
 * Access requests: an agent asks for the `ssh` tool with the tool ssh_access_request (hours 1 to
 * 720 or null for no limit, an optional level (observe or admin, default admin) and a reason), and the owner approves or rejects it in the chat or the
 * Inbox. The request is a library change of kind sshAccess (LibraryChange.ts); approving it writes
 * the agent's `layer` (above) at the level it asked for, for the hours it asked for, over the base, which is kept. The
 * request's own routes are the library-changes routes; the ones below are the owner's switch.
 *
 * Every agent may ask unless the owner switched it off for that agent (an owner-only setting, not
 * a tool-list entry: an agent's save or write_agent can neither add nor remove it). The tool is
 * also off for every agent while the user's SSH switch is off or the user has no servers: the
 * setting says which (`unavailable`), and its switch is shown disabled with those words.
 *
 * GET /api/v1/agents/:id/ssh-request-setting     SshRequestSetting; 404 for another user's agent
 * PUT /api/v1/agents/:id/ssh-request-setting     SshRequestSettingPut -> SshRequestSetting, applied
 *        at once. Turning it off withdraws the agent's waiting requests (status withdrawn, each
 *        pushed as a libraryChange row) and lists their ids in `withdrawnRequestIds`; turning it on
 *        again lists none. The Undo of the toast turns it on and restores them with
 *        POST /api/v1/library-changes/:id/restore
 * 400 for a bad body, naming the field in `issues`.
 */
export const SshRequestSettingPutSchema = v.strictObject(
  { canAsk: v.boolean('Must be true or false') },
  objectMessage,
);
export type SshRequestSettingPut = v.InferOutput<typeof SshRequestSettingPutSchema>;

// Why the request tool is off for every agent of the user, whatever the agent's own switch says.
export const sshRequestUnavailableReasons = ['sshSwitchOff', 'noServers'] as const;
export type SshRequestUnavailableReason = (typeof sshRequestUnavailableReasons)[number];

export const SshRequestSettingSchema = v.object({
  agentId: v.number(),
  // the owner's switch for this agent: false once switched off, whatever `unavailable` says
  canAsk: v.boolean(),
  // when it was switched off; null while it is on
  optedOutAt: v.nullable(v.string()),
  // sshSwitchOff: the user's SSH switch is off; noServers: the user has no server; null: neither
  unavailable: v.nullable(v.picklist(sshRequestUnavailableReasons)),
  // the requests this call withdrew
  withdrawnRequestIds: v.array(v.number()),
});
export type SshRequestSetting = v.InferOutput<typeof SshRequestSettingSchema>;
