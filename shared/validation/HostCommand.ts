import * as v from 'valibot';
import { queryNumber } from './queryNumber';

/*
 * The per-user audit log of server access (hostCommands, migration 103; server/modules/hostAccess/audit.ts):
 * one row per command an agent runs on a server. The row is written before the command runs
 * (status running) and closed when it ends. Command text, reason and output are stored, and shown,
 * scrubbed of the secret values the hub holds for the user (modules/secrets/redact.ts): each is
 * replaced by `[secret: <name>]`. A secret the hub does not hold, one that exists only on the server,
 * is not scrubbed. The raw text is never stored.
 *
 * level:
 *   observe  a probe from the registry, named in `probe`
 *   admin    a command (`command`), with the agent's `reason`
 * `serverId` and `grantId` name the server the command ran on and the grant that allowed it: plain
 * numbers with no key to a table yet, null until a command names them.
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
 *   the end. Every user reads only their own commands.
 * GET /api/v1/host/commands/:id
 *   HostCommandView, with its output. 404 for a command that does not exist or is another user's.
 * Access events: a request for SSH access (SshAccess.ts) and what became of it are rows of the same
 * log, told apart by `eventKind` (null on a command): requested, replaced (by a newer request of the
 * agent's), approved (`grantId` is the layer it wrote), rejected (`reason` is the owner's note),
 * withdrawn (`reason` is why) and refused (an approval the hub could not apply; `reason` says why).
 * An event row has level admin, status done, no probe, command, exit code or output; `requestId`
 * is the request it is about (null once that is deleted), `accessHours` the hours the request
 * asked for (null: no time limit), `agentId` the asking agent for every event (the one deciding
 * is the owner), and `reason` the agent's reason for requested and approved.
 * GET /api/v1/host/commands also takes `show`: commands (rows with no eventKind), requests (events
 * only) or all (the default).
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

// The most output a row keeps, in UTF-8 bytes; the table refuses more (migration 103).
export const hostCommandOutputMaxBytes = 256 * 1024;

export const HOST_COMMAND_PAGE_DEFAULT = 20;
export const HOST_COMMAND_PAGE_MAX = 100;

export const hostCommandEventKinds = [
  'requested',
  'replaced',
  'approved',
  'rejected',
  'withdrawn',
  'refused',
] as const;
export type HostCommandEventKind = (typeof hostCommandEventKinds)[number];

export const hostCommandShows = ['all', 'commands', 'requests'] as const;
export type HostCommandShow = (typeof hostCommandShows)[number];

export const HostCommandSummarySchema = v.object({
  id: v.number(),
  // null once the session or the agent is deleted: the log outlives both
  sessionId: v.nullable(v.string()),
  agentId: v.nullable(v.number()),
  level: v.picklist(hostCommandLevels),
  serverId: v.nullable(v.number()),
  grantId: v.nullable(v.number()),
  probe: v.nullable(v.string()),
  command: v.nullable(v.string()),
  reason: v.nullable(v.string()),
  detached: v.boolean(),
  status: v.picklist(hostCommandStatuses),
  startedAt: v.string(),
  finishedAt: v.nullable(v.string()),
  exitCode: v.nullable(v.number()),
  truncated: v.boolean(),
  // null on a command; the access event a row is otherwise
  eventKind: v.nullable(v.picklist(hostCommandEventKinds)),
  requestId: v.nullable(v.number()),
  accessHours: v.nullable(v.number()),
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
  show: v.optional(v.picklist(hostCommandShows, 'show must be all, commands or requests'), 'all'),
});
