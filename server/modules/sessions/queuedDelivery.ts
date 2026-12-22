import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { REACTION_COLUMNS, publishAll as publishReactions } from './reactions/store';
import type { ReactionRow } from './reactions/store';

/*
 * What happens to an owner action that was handed to the agent as a message: it is queued until the
 * agent reads the message, then delivered, or failed when the run errors, is stopped or dropped, or
 * the hub restarts first. Each kind of action keeps its rows in a table of its own with the same
 * delivery columns (sessionId, messageId, state, failure, deliveredAt), listed in TRACKED, and one
 * settle serves them all.
 */

interface Tracked {
  table: string;
  settle: (setClause: string, condition: string, bind: Array<unknown>) => Promise<number>;
}

const tracked = <Row extends object>(
  table: string,
  columns: string,
  publish: (rows: ReadonlyArray<Row>) => void,
): Tracked => ({
  table,
  settle: async (setClause, condition, bind) => {
    const rows = await sequelize.query<Row>(
      `UPDATE "${table}" SET ${setClause}
        WHERE "state" = 'queued' AND ${condition}
       RETURNING ${columns}`,
      { bind, type: QueryTypes.SELECT },
    );
    publish(rows);
    return rows.length;
  },
});

const TRACKED: ReadonlyArray<Tracked> = [
  tracked<ReactionRow>('sessionReactions', REACTION_COLUMNS, publishReactions),
];

const notHeld = (table: string): string => `NOT EXISTS (
  SELECT 1 FROM "heldMessages" AS "held"
  WHERE "held"."sessionId" = "${table}"."sessionId"
    AND ("held"."id" = "${table}"."messageId"
      OR "held"."carried" @> to_jsonb("${table}"."messageId"::text))
)`;

const messageWrites = new Map<string, Promise<void>>();

const logWriteFailure = (what: string, error: unknown): void => {
  console.error(`Recording ${what} failed`, error);
};

export const recordMessage = (
  sql: string,
  rowId: string,
  messageId: string,
  what: string,
): void => {
  const write = sequelize
    .query(sql, { bind: [rowId, messageId] })
    .then(
      () => undefined,
      (error: unknown) => {
        logWriteFailure(what, error);
      },
    )
    .finally(() => {
      messageWrites.delete(messageId);
    });
  messageWrites.set(messageId, write);
};

export const messageRecorded = async (messageId: string): Promise<void> => {
  await messageWrites.get(messageId);
};

const settleAll = async (
  setClause: string,
  condition: (table: string) => string,
  bind: Array<unknown>,
): Promise<number> => {
  const counts = await Promise.all(
    TRACKED.map(async (kind) => kind.settle(setClause, condition(kind.table), bind)),
  );
  return counts.reduce((sum, count) => sum + count, 0);
};

const settleDelivered = async (messageId: string): Promise<void> => {
  await messageRecorded(messageId);
  await settleAll(`"state" = 'delivered', "deliveredAt" = now()`, () => `"messageId" = $1`, [
    messageId,
  ]);
};

export const noteDelivered = (messageId: string): void => {
  settleDelivered(messageId).catch((error: unknown) => {
    console.error('Marking a queued action delivered failed', error);
  });
};

const failQueued = async (
  condition: (table: string) => string,
  bind: Array<unknown>,
  failure: string,
): Promise<number> =>
  settleAll(`"state" = 'failed', "failure" = $1`, condition, [failure, ...bind]);

const reported = (work: Promise<number>): void => {
  work.catch((error: unknown) => {
    console.error('Marking a queued action as not delivered failed', error);
  });
};

export const failQueuedAfterRunError = (sessionId: string, reason: string): void => {
  reported(
    failQueued(
      (table) => `"sessionId" = $2 AND "messageId" IS NOT NULL AND ${notHeld(table)}`,
      [sessionId],
      `The run failed before the agent read it: ${reason}`,
    ),
  );
};

export const failQueuedAfterDrop = (sessionId: string): void => {
  reported(
    failQueued(
      () => `"sessionId" = $2 AND "messageId" IS NOT NULL`,
      [sessionId],
      'The session was stopped before the agent read it.',
    ),
  );
};

export const failQueuedAfterStop = async (
  sessionId: string,
  messageIds: ReadonlyArray<string>,
): Promise<void> => {
  if (messageIds.length === 0) return;
  await failQueued(
    () => `"sessionId" = $2 AND "messageId" = ANY($3::uuid[])`,
    [sessionId, messageIds],
    'Stopped before the agent read it.',
  );
};

export const failQueuedAtStart = async (): Promise<number> =>
  settleAll(
    `"state" = 'failed', "failure" = 'The hub restarted before the agent read it.'`,
    (table) => notHeld(table),
    [],
  );
