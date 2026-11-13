import * as v from 'valibot';
import { queryNumber } from './queryNumber';

/*
 * The audit log of host access (hostCommands, migration 100; server/modules/hostAccess/audit.ts):
 * one row per command an agent runs on the hub's host. The row is written before the command runs
 * (status running) and closed when it ends. Command text, reason and output are stored, and shown,
 * scrubbed of the secret values the hub holds for the user (modules/secrets/redact.ts): each is
 * replaced by `[secret: <name>]`. A secret the hub does not hold, one that exists only on the host,
 * is not scrubbed. The raw text is never stored.
 *
 * level:
 *   observe  a probe from the registry, named in `probe`
 *   admin    a command (`command`) run in an admin host session (`adminSessionId`), with the agent's
 *            `reason`. `adminSessionId` is a plain number with no key to a table yet.
 *
 * status:
 *   running          the command has not ended
 *   done             it ended; `exitCode` says how (null when the transport has none)
 *   failed           it could not run or the transport failed; `output` holds the scrubbed error text
 *   interrupted      the hub stopped while it was running; there is no result to show
 *   detachedPending  a detached admin run whose result is not in yet; it survives a hub restart
 * Only running and detachedPending rows have no `finishedAt`. A row that has finished never changes.
 *
 * `output` is at most 256 KiB of UTF-8 (hostCommandOutputMaxBytes), cut after scrubbing and never in
 * the middle of a character; `truncated` is true when the command wrote more than was kept. A NUL
 * character cannot be stored in text, so each is stored as U+FFFD.
 *
 * GET /api/v1/host/commands?limit=<1-100, default 20>&before=<id>
 *   HostCommandPage: the caller's commands, newest first, without `output` (a page of full outputs
 *   could weigh megabytes), `nextBefore` the id to send as `before` for the next older page, null at
 *   the end. 403 for any user who is not the hub admin (HUB_ADMIN_USER_ID).
 * GET /api/v1/host/commands/:id
 *   HostCommandView, with its output. 403 for a user who is not the hub admin; 404 for a command
 *   that does not exist or is another user's.
 * A command that is begun, or that ends, reaches the owner's clients as a rowUpdated message of kind
 * hostCommand carrying the HostCommandView (RowUpdated.ts). Times are ISO text, as in JSON.
 */

export const hostCommandLevels = ['observe', 'admin'] as const;
export type HostCommandLevel = (typeof hostCommandLevels)[number];

export const hostCommandStatuses = [
  'running',
  'done',
  'failed',
  'interrupted',
  'detachedPending',
] as const;
export type HostCommandStatus = (typeof hostCommandStatuses)[number];

// The most output a row keeps, in UTF-8 bytes; the table refuses more (migration 100).
export const hostCommandOutputMaxBytes = 256 * 1024;

export const HOST_COMMAND_PAGE_DEFAULT = 20;
export const HOST_COMMAND_PAGE_MAX = 100;

export const HostCommandSummarySchema = v.object({
  id: v.number(),
  // null once the session or the agent is deleted: the log outlives both
  sessionId: v.nullable(v.string()),
  agentId: v.nullable(v.number()),
  level: v.picklist(hostCommandLevels),
  adminSessionId: v.nullable(v.number()),
  probe: v.nullable(v.string()),
  command: v.nullable(v.string()),
  reason: v.nullable(v.string()),
  detached: v.boolean(),
  status: v.picklist(hostCommandStatuses),
  startedAt: v.string(),
  finishedAt: v.nullable(v.string()),
  exitCode: v.nullable(v.number()),
  truncated: v.boolean(),
});
export type HostCommandSummary = v.InferOutput<typeof HostCommandSummarySchema>;

export const HostCommandViewSchema = v.object({
  ...HostCommandSummarySchema.entries,
  // null until the command ends
  output: v.nullable(v.string()),
});
export type HostCommandView = v.InferOutput<typeof HostCommandViewSchema>;

export const HostCommandPageSchema = v.object({
  commands: v.array(HostCommandSummarySchema),
  nextBefore: v.nullable(v.number()),
});
export type HostCommandPage = v.InferOutput<typeof HostCommandPageSchema>;

export const HostCommandListQuerySchema = v.object({
  before: v.optional(queryNumber('before', 1, Number.MAX_SAFE_INTEGER)),
  limit: v.optional(
    queryNumber('limit', 1, HOST_COMMAND_PAGE_MAX),
    String(HOST_COMMAND_PAGE_DEFAULT),
  ),
});
