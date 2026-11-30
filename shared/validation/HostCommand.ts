import * as v from 'valibot';
import { queryNumber } from './queryNumber';
import { SshUntilSchema } from './SshUntil';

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
 * is the request it is about (null once that is deleted), `accessUntil` how long the access it is about lasts
 * (SshAccess.ts SshUntil: hours, no limit, a card or a plan) and `accessLevel` its level, `accessHours`
 * the hours when accessUntil is hours (null for every other kind), `agentId` the asking agent for
 * every event (the one deciding is the owner), and `reason` the agent's reason for requested and
 * approved. For requested, replaced, rejected, withdrawn and refused accessUntil is what the agent
 * asked for; for approved it is what the owner granted, and `accessAskedUntil` is what the agent
 * asked for when the owner changed it (null when granted as asked). An event written before
 * migration 111 has them from its request, or accessUntil from accessHours (null when that is null too)
 * when the request is gone
 * (accessLevel then null).
 * GET /api/v1/host/commands also takes `show`: commands (rows with no eventKind), requests (events
 * only) or all (the default).
 * A command that is begun, or that ends, reaches the owner's clients as a rowUpdated message of kind
 * hostCommand carrying the HostCommandView (RowUpdated.ts). Times are ISO text, as in JSON.
 *
 * Live output (ssh and ssh_probe, not detached jobs): while a command runs, its output so far is
 * `output` of the running row, scrubbed, stdout and stderr in the order they arrived with no marker
 * between them, and each piece as it arrives is a rowUpdated message of kind hostCommandOutput
 * (HostCommandOutputChunk): `offset` is the length in characters (UTF-16 code units, JS string
 * length) of the running output before the piece, `text` the scrubbed piece. A client that holds the
 * running row appends a piece whose offset equals the length it holds, and reads the row again over
 * GET when it does not (a piece missed). Each stream is cut at 64 KiB as the stored output is: past
 * it nothing more is sent. A secret value that a piece ends in the start of is held back, per
 * stream, until the next piece shows whether it is one, so a piece never carries part of a value;
 * the held text reaches the client in the finished row. A value the user saved after the command
 * began is not scrubbed from the pieces (the GET and the finished row are). When the command ends,
 * the finished row replaces the live output: stdout, then the stderr marker and stderr, or the
 * error text; it is the source of truth.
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
  // how long the access of the event lasts (null for a command, and for an event whose request is gone
  // and whose hours were never kept); accessHours is its hours when it is hours
  accessUntil: v.nullable(SshUntilSchema),
  // the level of the access the event is about; null when it was not kept
  accessLevel: v.nullable(v.picklist(hostCommandLevels)),
  // an approval the owner changed: what the agent asked for, which accessUntil differs from; null
  // on every other event
  accessAskedUntil: v.nullable(SshUntilSchema),
});
export type HostCommandSummary = v.InferOutput<typeof HostCommandSummarySchema>;

export const HostCommandViewSchema = v.object({
  ...HostCommandSummarySchema.entries,
  // null until the command ends
  output: v.nullable(v.string()),
});
export type HostCommandView = v.InferOutput<typeof HostCommandViewSchema>;

export const HostCommandOutputChunkSchema = v.object({
  id: v.number(),
  offset: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
  text: v.string(),
});
export type HostCommandOutputChunk = v.InferOutput<typeof HostCommandOutputChunkSchema>;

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
