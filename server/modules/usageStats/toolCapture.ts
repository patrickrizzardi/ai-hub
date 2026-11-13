import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { durationBetween, toolLabel } from '../claude/toolEvents';
import { NO_REDACTION } from '../secrets/redact';
import type { Redactor } from '../secrets/redact';
import { loadRedactor } from '../secrets/userRedactor';
import { onRunClosed } from '../sessions/runLog';
import { BLOCKS_CTE, labelInput, storedCte } from '../sessions/transcriptSql';
import { bashColumns } from './toolClass';

/*
 * Writes a session's tool calls into toolCalls (migration 98) from its stored transcript: the same
 * rows, read by the same SQL (sessions/transcriptSql.ts), with the label and the duration made by
 * the same code (claude/toolEvents.ts toolLabel and durationBetween) as the session view's reload
 * (sessions/transcript.ts), so a captured call reads exactly as the session view shows it. Labels
 * are scrubbed with the session owner's redactor as it stands now, as the reload's are.
 *
 * One code path for both callers: every run's end (startToolCallCapture, reading the rows stored
 * since the run started) and the backfill (scripts/capture-tool-calls.ts, reading the whole
 * transcript). The SDK hands the hub a turn's result only once its transcript mirror has flushed
 * every entry before it (sdk.mjs, Query.readMessages awaits transcriptMirrorBatcher.flush() on the
 * result message and again when the stream ends or fails), so by the time a run's row is closed its
 * calls are in sessionMessages.
 *
 * A call is captured once it has a result: the first tool_use block with its id and the first
 * tool_result answering it. A call still waiting for its result when its run's capture reads it is
 * not captured by a later run's either, since each run's capture reads only the rows stored since
 * its own start (less RUN_MARGIN_MS); such a call waits for `bun run tools:capture --all`. Rows
 * already stored are skipped (ON CONFLICT on sessionId and toolUseId), so a capture can run any
 * number of times and only adds. `runId` is the session's run whose start and end (or open end) hold
 * the call's start, the latest to start on an overlap; null when none does. The rows go in sorted by
 * toolUseId, so a run's capture and the backfill writing one session at once take the key's locks
 * in the same order and cannot deadlock.
 *
 * A run's capture that fails is logged with its session and run ("Session <id>: capturing the tool
 * calls of run <runId> failed") and is not retried; its calls stay in the transcript. Running
 * `bun run tools:capture --all` by hand takes them (without --all the script reads only sessions
 * with no call stored yet, which leaves out a session whose earlier runs were captured).
 */

// What a run's capture reads back before the run's start, so a call whose entry was stored a
// moment before the run's row was opened is still read. Rows read twice are skipped by the key.
const RUN_MARGIN_MS = 60_000;

const SQL = `
WITH ${storedCte('($2::timestamptz IS NULL OR "createdAt" >= $2::timestamptz)')}, ${BLOCKS_CTE},
"uses" AS (
  SELECT DISTINCT ON ("useId") "useId", "timestamp", "name", ${labelInput('$3')} AS "input", "cwd"
  FROM "blocks"
  WHERE "type" = 'assistant' AND "kind" = 'tool_use' AND "useId" IS NOT NULL
  ORDER BY "useId", "id", "ord"
), "results" AS (
  SELECT DISTINCT ON ("resultFor") "resultFor", "timestamp", "isError" = 'true'::jsonb AS "isError"
  FROM "blocks"
  WHERE "type" = 'user' AND "kind" = 'tool_result'
  ORDER BY "resultFor", "id", "ord"
)
SELECT u."useId", coalesce(u."name", '') AS "name", u."input", u."cwd",
       u."timestamp" AS "startedAt", r."timestamp" AS "endedAt", coalesce(r."isError", false) AS "isError"
  FROM "uses" u
  JOIN "results" r ON r."resultFor" = u."useId"
 WHERE NOT EXISTS (
   SELECT 1 FROM "toolCalls" t WHERE t."sessionId" = $1 AND t."toolUseId" = u."useId")`;

interface CallSql {
  useId: string;
  name: string;
  input: Record<string, unknown> | null;
  cwd: string | null;
  startedAt: string;
  endedAt: string;
  isError: boolean;
}

const INSERT = `
INSERT INTO "toolCalls" ("sessionId", "runId", "toolUseId", "name", "label", "startedAt",
                         "durationMs", "isError", "bashGroup", "testKey")
SELECT $1::uuid,
       (SELECT r."runId" FROM "runs" r
         WHERE r."sessionId" = $1::uuid AND r."startedAt" <= x."startedAt"
           AND (r."endedAt" IS NULL OR x."startedAt" <= r."endedAt")
         ORDER BY r."startedAt" DESC, r."id" DESC LIMIT 1),
       x."toolUseId", x."name", x."label", x."startedAt", x."durationMs", x."isError",
       x."bashGroup", x."testKey"
  FROM unnest($2::text[], $3::text[], $4::text[], $5::timestamptz[], $6::int[], $7::boolean[],
              $8::text[], $9::text[])
       AS x("toolUseId", "name", "label", "startedAt", "durationMs", "isError", "bashGroup",
            "testKey")
 ORDER BY x."toolUseId" COLLATE "C"
ON CONFLICT ("sessionId", "toolUseId") DO NOTHING`;

// The longest duration the column holds (a call of more than 24 days is cut to it).
const MAX_MS = 2_147_483_647;

/*
 * Captures the session's calls stored since `since` (the whole transcript when null) that are not
 * in toolCalls yet; how many it added. A call whose start the database cannot read is skipped.
 */
export const captureToolCalls = async (
  sessionId: string,
  since: Date | null = null,
): Promise<number> => {
  const [owner] = await sequelize.query<{ userId: string | null }>(
    'SELECT "userId" FROM "sessions" WHERE "id" = $1',
    { bind: [sessionId], type: QueryTypes.SELECT },
  );
  if (owner === undefined) return 0;
  const redactor: Redactor =
    owner.userId === null ? NO_REDACTION : await loadRedactor(Number(owner.userId));
  const calls = await sequelize.query<CallSql>(SQL, {
    bind: [sessionId, since === null ? null : since.toISOString(), redactor.reach],
    type: QueryTypes.SELECT,
  });
  const rows = calls.filter((call) => Number.isFinite(Date.parse(call.startedAt)));
  if (rows.length === 0) return 0;
  const labels = rows.map((call) => toolLabel(call.name, call.input ?? {}, call.cwd, redactor));
  const bash = rows.map((call, i) => bashColumns(call.name, labels[i] ?? ''));
  const [, added] = await sequelize.query(INSERT, {
    bind: [
      sessionId,
      rows.map((call) => call.useId),
      rows.map((call) => call.name),
      labels,
      rows.map((call) => new Date(call.startedAt).toISOString()),
      rows.map((call) => Math.min(MAX_MS, durationBetween(call.startedAt, call.endedAt))),
      rows.map((call) => call.isError),
      bash.map((columns) => columns.bashGroup),
      bash.map((columns) => columns.testKey),
    ],
    type: QueryTypes.INSERT,
  });
  return typeof added === 'number' ? added : 0;
};

export interface BackfillCounts {
  // sessions read, sessions that gained at least one call, calls added, sessions whose capture failed
  sessions: number;
  captured: number;
  calls: number;
  failed: Array<string>;
}

const BACKFILL_BATCH = 200;
const BACKFILL_AT_ONCE = 4;

/*
 * Captures the history (scripts/capture-tool-calls.ts): every session with a stored assistant entry
 * and no tool call in toolCalls yet, or with `all` every such session whatever it holds, read in
 * batches of `batch` sessions by id, `BACKFILL_AT_ONCE` at a time. Idempotent like each capture: a
 * second pass adds only what the first did not. A session whose capture fails is counted and named,
 * and the rest carry on. `onBatch` is told the counts so far after each batch.
 */
export const backfillToolCalls = async ({
  all = false,
  batch = BACKFILL_BATCH,
  onBatch,
}: {
  all?: boolean;
  batch?: number;
  onBatch?: (counts: BackfillCounts) => void;
} = {}): Promise<BackfillCounts> => {
  const counts: BackfillCounts = { sessions: 0, captured: 0, calls: 0, failed: [] };
  let after = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const ids = await sequelize.query<{ id: string }>(
      `SELECT s."id" FROM "sessions" s
        WHERE s."id" > $1::uuid
          AND EXISTS (SELECT 1 FROM "sessionMessages" m
                       WHERE m."sessionId" = s."id" AND m."subpath" = '' AND m."type" = 'assistant')
          AND ($3::boolean OR NOT EXISTS (SELECT 1 FROM "toolCalls" t WHERE t."sessionId" = s."id"))
        ORDER BY s."id" LIMIT $2`,
      { bind: [after, batch, all], type: QueryTypes.SELECT },
    );
    const last = ids.at(-1);
    if (last === undefined) return counts;
    after = last.id;
    for (let i = 0; i < ids.length; i += BACKFILL_AT_ONCE) {
      await Promise.all(
        ids.slice(i, i + BACKFILL_AT_ONCE).map(async ({ id }) => {
          counts.sessions += 1;
          try {
            const added = await captureToolCalls(id);
            counts.calls += added;
            if (added > 0) counts.captured += 1;
          } catch (error) {
            counts.failed.push(id);
            console.error(`Session ${id}: capturing its tool calls failed`, error);
          }
        }),
      );
    }
    onBatch?.(counts);
  }
};

let started = false;

// How many run captures go at once, as the backfill's; the rest wait their turn in the order their
// runs closed. Each is several queries on the shared pool, and a restart closes every run the last
// process left open in one go (sessions/runLog.ts reconcileRuns), so with no limit those captures
// would crowd the boot queries behind them out of the pool.
export const CAPTURES_AT_ONCE = BACKFILL_AT_ONCE;

let capturing = 0;
const waiting: Array<() => void> = [];

// Runs `work` once fewer than CAPTURES_AT_ONCE run captures are going; settles as it does.
export const inCaptureSlot = async <T>(work: () => Promise<T>): Promise<T> => {
  if (capturing >= CAPTURES_AT_ONCE) {
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
    });
  } else {
    capturing += 1;
  }
  try {
    return await work();
  } finally {
    // the slot passes straight to the next in line, so a newcomer never jumps the queue
    const next = waiting.shift();
    if (next === undefined) capturing -= 1;
    else next();
  }
};

// The run captures still going or waiting for a slot, each settling once it has landed or been
// logged as failed.
const inFlight = new Set<Promise<void>>();

// Settles once every run capture started before the call has landed or been logged as failed.
export const runCapturesSettled = async (): Promise<void> => {
  await Promise.all([...inFlight]);
};

/*
 * Captures each run's calls once its row is closed (sessions/runLog.ts onRunClosed), in the
 * background, CAPTURES_AT_ONCE at a time; that includes the runs the hub closes at its start
 * (reconcileRuns), so this has to be started before them. A capture that fails is logged with the
 * session and run and dropped: it never touches the run. The calls it missed stay in the transcript
 * (see the header for taking them).
 */
export const startToolCallCapture = (): void => {
  if (started) return;
  started = true;
  onRunClosed(({ sessionId, runId, startedAt }) => {
    const capture: Promise<void> = inCaptureSlot(async () =>
      captureToolCalls(sessionId, new Date(startedAt.getTime() - RUN_MARGIN_MS)),
    ).then(
      () => {
        inFlight.delete(capture);
      },
      (error: unknown) => {
        inFlight.delete(capture);
        console.error(
          `Session ${sessionId}: capturing the tool calls of run ${runId} failed`,
          error,
        );
      },
    );
    inFlight.add(capture);
  });
};
