import { QueryTypes } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import {
  HOST_COMMAND_PAGE_DEFAULT,
  HostCommandListQuerySchema,
  hostCommandEventKinds,
  hostCommandLevels,
  hostCommandOutputMaxBytes,
} from '../../../shared/validation/HostCommand';
import type {
  HostCommandEventKind,
  HostCommandLevel,
  HostCommandPage,
  HostCommandStatus,
  HostCommandSummary,
  HostCommandView,
} from '../../../shared/validation/HostCommand';
import { publishRowUpdated } from '../library/rowUpdated';
import { hoursOfUntil, SshUntilSchema } from '../../../shared/validation/SshUntil';
import type { SshUntil } from '../../../shared/validation/SshUntil';
import type { Redactor } from '../secrets/redact';
import { loadRedactor } from '../secrets/userRedactor';
import { alreadyEnded, attempt, noSuchCommand, parseInput } from './errors';
import { liveOutputOf } from './liveOutput';
import type { HostAccessResult } from './errors';

/*
 * The audit log of host access: every command an agent runs on the hub's host, an observe probe or
 * an admin command, recorded in `hostCommands` (migration 103; shared/validation/HostCommand.ts has
 * the rows, the routes and the statuses).
 *
 * The order is the contract. beginCommand writes the row, status running, before the caller runs
 * anything; finishCommand or failCommand closes it; a hub that stopped between the two leaves a
 * running row, which interruptRunning marks interrupted when the next one starts. A row that has
 * ended never changes again.
 *
 * A detached command (ssh tool, card #427) is written detachedPending with its `jobId`, the name of
 * its job folder on the server: it outlives the hub that started it, so a restart leaves it as it
 * is, and whichever hub is running collects its result later (pendingDetachedCommands) and closes
 * it with finishCommand or failCommand like any other.
 *
 * Nothing raw is stored or returned. Each text (the probe, the command, the reason, the output, an
 * error) is scrubbed of the secret values the hub holds for the row's user (secrets/redact.ts),
 * through a redactor loaded afresh for every write, so a value saved a moment ago is already
 * caught. The scrub comes before the cut to 256 KiB: a value the cut splits would no longer match,
 * and its visible part would be stored. What the caller gets back from finishCommand and
 * failCommand is exactly what was stored, so the agent sees what the log shows. If the redactor
 * cannot be loaded the write is refused as 'failed' and nothing is stored: the row stays running
 * until the next start marks it interrupted, never holding text that was not scrubbed.
 *
 * While a command runs its output is shown live (liveOutput.ts, HostCommand.ts), never stored until
 * the row is closed.
 *
 * Each user reads only their own rows (listCommands, findCommand); another user's row is 'notFound'.
 * What is read, or pushed when a row ends, is scrubbed again with the values the user holds then, so
 * a value saved after a row was written is not shown either.
 * Every function answers a HostAccessResult
 * (errors.ts) and none throws; a thrown database error is caught here and answered as 'failed'.
 */

// The most a command, a reason or an error text may hold, in characters.
const MAX_TEXT_CHARACTERS = 256 * 1024;
const MAX_PROBE_CHARACTERS = 255;

const TextSchema = v.pipe(
  v.string(),
  v.minLength(1, 'Must not be empty'),
  v.maxLength(MAX_TEXT_CHARACTERS),
);

const BeginInputSchema = v.pipe(
  v.object({
    userId: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
    sessionId: v.nullable(v.pipe(v.string(), v.uuid())),
    agentId: v.nullable(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
    level: v.picklist(hostCommandLevels),
    serverId: v.nullable(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
    grantId: v.nullable(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
    probe: v.nullable(
      v.pipe(v.string(), v.minLength(1, 'Must not be empty'), v.maxLength(MAX_PROBE_CHARACTERS)),
    ),
    command: v.nullable(TextSchema),
    reason: v.nullable(TextSchema),
    detached: v.boolean(),
    // the job's name on the server: set exactly when the command is detached
    jobId: v.optional(v.nullable(v.pipe(v.string(), v.uuid())), null),
  }),
  v.forward(
    v.check(
      (input) => (input.level === 'observe' ? input.probe !== null : input.command !== null),
      'An observe command needs its probe, an admin command its command',
    ),
    ['level'],
  ),
  v.forward(
    v.check(
      (input) => input.detached === (input.jobId !== null),
      'A detached command needs its jobId, and any other has none',
    ),
    ['jobId'],
  ),
);

export type BeginCommandInput = v.InferInput<typeof BeginInputSchema>;

// The exitCode column is an INTEGER (migration 103): a wider value is refused here, by name, not
// by the database after the command has already run.
const INT32_MIN = -(2 ** 31);
const INT32_MAX = 2 ** 31 - 1;

const CommandIdSchema = v.pipe(v.number(), v.safeInteger(), v.minValue(1));

const FinishInputSchema = v.object({
  id: CommandIdSchema,
  exitCode: v.nullable(
    v.pipe(v.number(), v.safeInteger(), v.minValue(INT32_MIN), v.maxValue(INT32_MAX)),
  ),
  output: v.string(),
  truncated: v.optional(v.boolean()),
});

const FailInputSchema = v.object({ id: CommandIdSchema, error: v.string() });

export interface CommandResult {
  // null when the transport has none (the command was killed, or never reported one)
  exitCode: number | null;
  output: string;
  // true when the caller already cut the output before handing it over. The cut must keep the
  // output's start: the tail that may begin a secret value is dropped, a head is not checked
  truncated?: boolean;
}

// What was stored, and so what the caller shows: scrubbed, and cut to the cap.
export interface StoredOutput {
  output: string;
  truncated: boolean;
}

// A row as the database returns it: bigint columns arrive as text.
interface HostCommandRow {
  id: string;
  sessionId: string | null;
  agentId: string | null;
  level: HostCommandLevel;
  serverId: string | null;
  grantId: string | null;
  probe: string | null;
  command: string | null;
  reason: string | null;
  detached: boolean;
  status: HostCommandStatus;
  startedAt: Date;
  finishedAt: Date | null;
  exitCode: number | null;
  truncated: boolean;
  eventKind: HostCommandEventKind | null;
  requestId: string | null;
  accessHours: number | null;
  accessUntil: SshUntil | null;
  accessLevel: HostCommandLevel | null;
  accessAskedUntil: SshUntil | null;
  output?: string | null;
}

const SUMMARY_COLUMNS = `"id", "sessionId", "agentId", "level", "serverId", "grantId", "probe", "command",
  "reason", "detached", "status", "startedAt", "finishedAt", "exitCode", "truncated", "eventKind",
  "requestId", "accessHours", "accessUntil", "accessLevel", "accessAskedUntil"`;
const VIEW_COLUMNS = `${SUMMARY_COLUMNS}, "output"`;

const optionalNumber = (value: string | null): number | null =>
  value === null ? null : Number(value);

const summaryOf = (row: HostCommandRow): HostCommandSummary => ({
  id: Number(row.id),
  sessionId: row.sessionId,
  agentId: optionalNumber(row.agentId),
  level: row.level,
  serverId: optionalNumber(row.serverId),
  grantId: optionalNumber(row.grantId),
  probe: row.probe,
  command: row.command,
  reason: row.reason,
  detached: row.detached,
  status: row.status,
  startedAt: row.startedAt.toISOString(),
  finishedAt: row.finishedAt === null ? null : row.finishedAt.toISOString(),
  exitCode: row.exitCode,
  truncated: row.truncated,
  eventKind: row.eventKind,
  requestId: optionalNumber(row.requestId),
  accessHours: row.accessHours,
  accessUntil: row.accessUntil,
  accessLevel: row.accessLevel,
  accessAskedUntil: row.accessAskedUntil,
});

const viewOf = (row: HostCommandRow): HostCommandView => ({
  ...summaryOf(row),
  output: row.output ?? null,
});

// A NUL cannot be stored in a Postgres text column; it is stored as U+FFFD.
const withoutNul = (text: string): string => text.replaceAll('\u0000', '�');

const scrubbed = (redactor: Redactor, text: string): string => redactor.text(withoutNul(text));

const scrubbedOrNull = (redactor: Redactor, text: string | null): string | null =>
  text === null ? null : scrubbed(redactor, text);

/*
 * A row as it may be shown: its texts scrubbed again with the user's values as they stand now, since
 * a value saved after the row was written (mid-run, or long after) is not scrubbed in what was
 * stored. A cut output may end in the first part of such a value, so its tail is dropped as `settled`
 * drops it. O(n) time and memory in the row's text, times the number of values the user holds.
 */
const shownSummary = (redactor: Redactor, row: HostCommandSummary): HostCommandSummary => ({
  ...row,
  probe: scrubbedOrNull(redactor, row.probe),
  command: scrubbedOrNull(redactor, row.command),
  reason: scrubbedOrNull(redactor, row.reason),
});

const shownOutput = (redactor: Redactor, row: HostCommandView): string | null => {
  if (row.output === null) return null;
  return row.truncated ? redactor.settled(row.output) : redactor.text(row.output);
};

const shownView = (redactor: Redactor, row: HostCommandView): HostCommandView => ({
  ...shownSummary(redactor, row),
  output: shownOutput(redactor, row),
});

// A UTF-8 byte of 10xxxxxx, which continues a character that started in an earlier byte.
const isContinuationByte = (byte: number | undefined): boolean =>
  byte !== undefined && byte >= 0x80 && byte <= 0xbf;

/*
 * The text cut to at most `maxBytes` bytes of UTF-8, never in the middle of a character, and whether
 * anything was cut. O(n) time, O(n) memory: encodes a copy.
 */
export const capUtf8Bytes = (
  text: string,
  maxBytes: number,
): { text: string; truncated: boolean } => {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) return { text, truncated: false };
  let end = maxBytes;
  // the first dropped byte continues a character that started earlier: step back to where it starts
  while (end > 0 && isContinuationByte(bytes[end])) end -= 1;
  return { text: bytes.subarray(0, end).toString('utf8'), truncated: true };
};

/*
 * Writes the row for a command about to run, status running (detachedPending for a detached one),
 * and answers its id. The command, the
 * probe and the reason are stored scrubbed. Call it before anything runs: a command that could not
 * be logged must not run, so a refusal here is the caller's reason not to start. Announces the row
 * to the user's clients.
 */
export const beginCommand = async (input: BeginCommandInput): Promise<HostAccessResult<number>> => {
  const parsed = parseInput(BeginInputSchema, input);
  if (!parsed.ok) return parsed;
  const row = parsed.value;
  return attempt(async () => {
    const redactor = await loadRedactor(row.userId);
    const [inserted] = await sequelize.query<HostCommandRow>(
      `INSERT INTO "hostCommands" ("userId", "sessionId", "agentId", "level", "serverId",
         "grantId", "probe", "command", "reason", "detached", "jobId", "status")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
         CASE WHEN $10 THEN 'detachedPending' ELSE 'running' END)
       RETURNING ${VIEW_COLUMNS}`,
      {
        bind: [
          row.userId,
          row.sessionId,
          row.agentId,
          row.level,
          row.serverId,
          row.grantId,
          scrubbedOrNull(redactor, row.probe),
          scrubbedOrNull(redactor, row.command),
          scrubbedOrNull(redactor, row.reason),
          row.detached,
          row.jobId,
        ],
        type: QueryTypes.SELECT,
      },
    );
    if (inserted === undefined) throw new Error('The insert of a host command returned no row');
    publishRowUpdated(row.userId, {
      type: 'rowUpdated',
      kind: 'hostCommand',
      row: viewOf(inserted),
    });
    return Number(inserted.id);
  });
};

const EventInputSchema = v.object({
  userId: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  sessionId: v.nullable(v.pipe(v.string(), v.uuid())),
  agentId: v.nullable(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
  eventKind: v.picklist(hostCommandEventKinds),
  requestId: v.nullable(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
  // what the access of the event lasts (accessHours is derived from it), its level, and for an approval
  // the owner changed what the agent asked for (HostCommand.ts)
  accessUntil: v.nullable(SshUntilSchema),
  accessLevel: v.nullable(v.picklist(hostCommandLevels)),
  accessAskedUntil: v.nullable(SshUntilSchema),
  grantId: v.nullable(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
  reason: v.nullable(TextSchema),
});

// A value for a jsonb column; the driver would send an object as a Postgres array
const jsonOrNull = (value: SshUntil | null): string | null =>
  value === null ? null : JSON.stringify(value);

export type AccessEventInput = v.InferInput<typeof EventInputSchema>;

/*
 * Writes an access event of a request for SSH access (HostCommand.ts: requested, replaced, approved,
 * rejected, withdrawn, refused) as a row of the log, already done: level admin, no command, exit
 * code or output. accessHours is the hours of accessUntil. The reason (the agent's, the owner's note, or why) is stored scrubbed. Announces
 * the row. Answers the row's id. Never throws; a caller that must not fail on it logs the refusal.
 */
export const recordAccessEvent = async (
  input: AccessEventInput,
): Promise<HostAccessResult<number>> => {
  const parsed = parseInput(EventInputSchema, input);
  if (!parsed.ok) return parsed;
  const event = parsed.value;
  return attempt(async () => {
    const redactor = await loadRedactor(event.userId);
    const [inserted] = await sequelize.query<HostCommandRow>(
      `INSERT INTO "hostCommands" ("userId", "sessionId", "agentId", "level", "grantId", "reason",
         "detached", "status", "finishedAt", "eventKind", "requestId", "accessHours", "accessUntil",
         "accessLevel", "accessAskedUntil")
       VALUES ($1, $2, $3, 'admin', $4, $5, false, 'done', now(), $6, $7, $8, $9::jsonb, $10, $11::jsonb)
       RETURNING ${VIEW_COLUMNS}`,
      {
        bind: [
          event.userId,
          event.sessionId,
          event.agentId,
          event.grantId,
          scrubbedOrNull(redactor, event.reason),
          event.eventKind,
          event.requestId,
          event.accessUntil === null ? null : hoursOfUntil(event.accessUntil),
          jsonOrNull(event.accessUntil),
          event.accessLevel,
          jsonOrNull(event.accessAskedUntil),
        ],
        type: QueryTypes.SELECT,
      },
    );
    if (inserted === undefined) throw new Error('The insert of an access event returned no row');
    publishRowUpdated(event.userId, {
      type: 'rowUpdated',
      kind: 'hostCommand',
      row: viewOf(inserted),
    });
    return Number(inserted.id);
  });
};

/*
 * Closes a command that has not ended with the text it left, scrubbed and cut. One conditional
 * UPDATE: a row that ended meanwhile is left as it is and answered as already ended. O(n) time and
 * memory in the text, times the number of secret values the user holds (the scrub).
 */
const closeCommand = async (
  id: number,
  ending: {
    status: 'done' | 'failed';
    exitCode: number | null;
    text: string;
    // true when the caller already cut the text before handing it over
    alreadyCut: boolean;
  },
): Promise<HostAccessResult<StoredOutput>> =>
  attempt(async () => {
    const { status, exitCode, text, alreadyCut } = ending;
    const [owner] = await sequelize.query<{ userId: string }>(
      'SELECT "userId" FROM "hostCommands" WHERE "id" = $1',
      { bind: [id], type: QueryTypes.SELECT },
    );
    if (owner === undefined) throw noSuchCommand();
    const userId = Number(owner.userId);
    const redactor = await loadRedactor(userId);
    // A text the caller cut may end in the first part of a value, which no exact match catches:
    // `settled` scrubs it and drops a tail that could be such a start, as a stream would hold it.
    const scrubbedText = alreadyCut ? redactor.settled(withoutNul(text)) : scrubbed(redactor, text);
    const kept = capUtf8Bytes(scrubbedText, hostCommandOutputMaxBytes);
    const truncated = kept.truncated || alreadyCut;
    const [closed] = await sequelize.query<HostCommandRow>(
      `UPDATE "hostCommands"
          SET "status" = $2, "finishedAt" = now(), "exitCode" = $3, "output" = $4, "truncated" = $5
        WHERE "id" = $1 AND "status" IN ('running', 'detachedPending')
        RETURNING ${VIEW_COLUMNS}`,
      { bind: [id, status, exitCode, kept.text, truncated], type: QueryTypes.SELECT },
    );
    if (closed === undefined) throw alreadyEnded();
    // the command, probe and reason were scrubbed at begin, with the values held then
    publishRowUpdated(userId, {
      type: 'rowUpdated',
      kind: 'hostCommand',
      row: shownView(redactor, viewOf(closed)),
    });
    return { output: kept.text, truncated };
  });

/*
 * Closes a command that ran to its end (done, whatever its exit code) with its output, scrubbed and
 * cut to 256 KiB, and answers what was stored for the caller to show. An id that is not a positive
 * integer, or an exit code that is not null or a 32-bit integer, is 'invalid' and names the field.
 * A command that was never begun is 'notFound', one that already ended 'conflict'.
 */
export const finishCommand = async (
  id: number,
  result: CommandResult,
): Promise<HostAccessResult<StoredOutput>> => {
  const parsed = parseInput(FinishInputSchema, {
    id,
    exitCode: result.exitCode,
    output: result.output,
    truncated: result.truncated,
  });
  if (!parsed.ok) return parsed;
  const input = parsed.value;
  return closeCommand(input.id, {
    status: 'done',
    exitCode: input.exitCode,
    text: input.output,
    alreadyCut: input.truncated ?? false,
  });
};

/*
 * Closes a command that could not run, or whose transport failed, as failed, with the error text
 * stored in `output` scrubbed and cut like any output; answers what was stored. Pass the error's
 * message, not its stack: a stack can hold paths and arguments that are not the caller's to log.
 */
export const failCommand = async (
  id: number,
  error: string,
): Promise<HostAccessResult<StoredOutput>> => {
  const parsed = parseInput(FailInputSchema, { id, error });
  if (!parsed.ok) return parsed;
  return closeCommand(parsed.value.id, {
    status: 'failed',
    exitCode: null,
    text: parsed.value.error,
    alreadyCut: false,
  });
};

/*
 * For the start of the hub: every command still running was cut off by the last process, which is
 * gone, so it is marked interrupted. A detachedPending row is left: its run goes on without the
 * hub, and the collector (pendingDetachedCommands) closes it. Answers how many rows it closed. Announces nothing: no client is connected yet, and each
 * reloads the log over GET when it connects.
 */
export const interruptRunning = async (): Promise<HostAccessResult<number>> =>
  attempt(async () => {
    const closed = await sequelize.query<{ id: string }>(
      `UPDATE "hostCommands" SET "status" = 'interrupted', "finishedAt" = now()
        WHERE "status" = 'running'
        RETURNING "id"`,
      { type: QueryTypes.SELECT },
    );
    return closed.length;
  });

/*
 * A page of the user's own commands, newest first, without their outputs
 * (HostCommand.ts HostCommandListQuerySchema).
 */
export const listCommands = async (
  userId: number,
  query: unknown,
): Promise<HostAccessResult<HostCommandPage>> => {
  const parsed = parseInput(HostCommandListQuerySchema, query ?? {});
  if (!parsed.ok) return parsed;
  const { before, limit = HOST_COMMAND_PAGE_DEFAULT, show } = parsed.value;
  return attempt(async () => {
    // one more than the page, to know whether an older page exists
    const rows = await sequelize.query<HostCommandRow>(
      `SELECT ${SUMMARY_COLUMNS} FROM "hostCommands"
        WHERE "userId" = $1 AND ($2::bigint IS NULL OR "id" < $2::bigint)
          AND ($4 = 'all' OR ($4 = 'commands') = ("eventKind" IS NULL))
        ORDER BY "id" DESC
        LIMIT $3`,
      { bind: [userId, before ?? null, limit + 1, show], type: QueryTypes.SELECT },
    );
    const redactor = await loadRedactor(userId);
    const page = rows.slice(0, limit).map((row) => shownSummary(redactor, summaryOf(row)));
    const last = page.at(-1);
    return {
      commands: page,
      nextBefore: rows.length > limit && last !== undefined ? last.id : null,
    };
  });
};

/*
 * One of the user's own commands with its output. Another user's is 'notFound'. A command that is
 * still running here has its output so far (liveOutput.ts), scrubbed again with the user's values
 * as they stand now; any other has the stored output, null until it ends.
 */
export const findCommand = async (
  userId: number,
  id: number,
): Promise<HostAccessResult<HostCommandView>> =>
  attempt(async () => {
    const [row] = await sequelize.query<HostCommandRow>(
      `SELECT ${VIEW_COLUMNS} FROM "hostCommands" WHERE "id" = $1 AND "userId" = $2`,
      { bind: [id, userId], type: QueryTypes.SELECT },
    );
    if (row === undefined) throw noSuchCommand();
    const live = row.status === 'running' ? liveOutputOf(userId, id) : null;
    const view = viewOf(row);
    return shownView(await loadRedactor(userId), live === null ? view : { ...view, output: live });
  });

// A detached command whose result has not been collected (status detachedPending), as the collector
// needs it. `command` is the stored, scrubbed text.
export interface PendingDetachedCommand {
  id: number;
  userId: number;
  sessionId: string | null;
  agentId: number | null;
  serverId: number | null;
  jobId: string;
  command: string | null;
}

/*
 * Every detached command still waiting for its result, oldest first, whatever its user: the hub
 * collects for all of them. O(n) rows, served by the partial index of migration 107.
 */
export const pendingDetachedCommands = async (): Promise<
  HostAccessResult<Array<PendingDetachedCommand>>
> =>
  attempt(async () => {
    const rows = await sequelize.query<{
      id: string;
      userId: string;
      sessionId: string | null;
      agentId: string | null;
      serverId: string | null;
      jobId: string;
      command: string | null;
    }>(
      `SELECT "id", "userId", "sessionId", "agentId", "serverId", "jobId", "command"
         FROM "hostCommands" WHERE "status" = 'detachedPending' AND "jobId" IS NOT NULL
        ORDER BY "id"`,
      { type: QueryTypes.SELECT },
    );
    return rows.map((row) => ({
      id: Number(row.id),
      userId: Number(row.userId),
      sessionId: row.sessionId,
      agentId: optionalNumber(row.agentId),
      serverId: optionalNumber(row.serverId),
      jobId: row.jobId,
      command: row.command,
    }));
  });
