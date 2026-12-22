import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../../database/models';
import type {
  PressKind,
  PressState,
  PressView,
  Step,
  StepAnswer,
  WalkthroughState,
  WalkthroughView,
} from '../../../../shared/validation/Walkthrough';
import { publishRowUpdated } from '../../library';
import type { Walkthrough } from './rules';

export interface WalkthroughRow {
  id: string;
  sessionId: string;
  userId: string | number;
  sessionIds: Array<string>;
  liveSessionId: string;
  agentName: string;
  title: string;
  state: WalkthroughState;
  endReason: string | null;
  waiting: boolean;
  steps: Array<Step>;
  createdAt: Date;
  endedAt: Date | null;
}

export interface PressRow {
  id: string;
  walkthroughId: string;
  sessionId: string;
  stepKey: string;
  kind: PressKind;
  answer: StepAnswer | null;
  text: string;
  state: PressState;
  failure: string | null;
  messageId: string | null;
  createdAt: Date;
  deliveredAt: Date | null;
}

export const WALKTHROUGH_COLUMNS = `"id", "sessionId", "userId", "sessionIds", "liveSessionId",
  "agentName", "title", "state", "endReason", "waiting", "steps", "createdAt", "endedAt"`;

export const PRESS_COLUMNS = `"id", "walkthroughId", "sessionId", "stepKey", "kind", "answer", "text",
  "state", "failure", "messageId", "createdAt", "deliveredAt"`;

interface Runner {
  transaction?: Transaction;
}

export const walkthroughRows = async (
  sql: string,
  bind: Array<unknown>,
  { transaction }: Runner = {},
): Promise<Array<WalkthroughRow>> =>
  sequelize.query<WalkthroughRow>(sql, {
    bind,
    type: QueryTypes.SELECT,
    ...(transaction === undefined ? {} : { transaction }),
  });

export const pressRows = async (
  sql: string,
  bind: Array<unknown>,
  { transaction }: Runner = {},
): Promise<Array<PressRow>> =>
  sequelize.query<PressRow>(sql, {
    bind,
    type: QueryTypes.SELECT,
    ...(transaction === undefined ? {} : { transaction }),
  });

const pressViewOf = (row: PressRow): PressView => ({
  id: row.id,
  stepKey: row.stepKey,
  kind: row.kind,
  answer: row.answer,
  state: row.state,
  failure: row.failure,
  createdAt: row.createdAt.toISOString(),
  deliveredAt: row.deliveredAt?.toISOString() ?? null,
});

export const walkthroughViewOf = (
  row: WalkthroughRow,
  presses: ReadonlyArray<PressRow>,
): WalkthroughView => ({
  id: row.id,
  sessionId: row.sessionId,
  sessionIds: row.sessionIds,
  liveSessionId: row.liveSessionId,
  agentName: row.agentName,
  title: row.title,
  state: row.state,
  endReason: row.endReason,
  waiting: row.waiting,
  steps: row.steps,
  presses: presses.map(pressViewOf),
  createdAt: row.createdAt.toISOString(),
  endedAt: row.endedAt?.toISOString() ?? null,
});

export const rulesStateOf = (row: WalkthroughRow): Walkthrough => ({
  title: row.title,
  state: row.state,
  endReason: row.endReason,
  waiting: row.waiting,
  steps: row.steps,
  endedAt: row.endedAt?.toISOString() ?? null,
});

export const readWalkthrough = async (
  userId: number,
  id: string,
  runner: Runner & { forUpdate?: boolean } = {},
): Promise<WalkthroughRow | null> => {
  const [row] = await walkthroughRows(
    `SELECT ${WALKTHROUGH_COLUMNS} FROM "sessionWalkthroughs"
      WHERE "id" = $1 AND "userId" = $2${runner.forUpdate === true ? ' FOR UPDATE' : ''}`,
    [id, userId],
    runner,
  );
  return row ?? null;
};

export const pressesOf = async (
  walkthroughId: string,
  runner: Runner = {},
): Promise<Array<PressRow>> =>
  pressRows(
    `SELECT ${PRESS_COLUMNS} FROM "walkthroughPresses"
      WHERE "walkthroughId" = $1 ORDER BY "createdAt", "id"`,
    [walkthroughId],
    runner,
  );

export const viewOfId = async (userId: number, id: string): Promise<WalkthroughView | null> => {
  const row = await readWalkthrough(userId, id);
  return row === null ? null : walkthroughViewOf(row, await pressesOf(id));
};

export const publishWalkthrough = async (userId: number, id: string): Promise<void> => {
  const view = await viewOfId(userId, id);
  if (view === null) return;
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'walkthrough', row: view });
};

export const publishWalkthroughInBackground = (userId: number, id: string): void => {
  publishWalkthrough(userId, id).catch((error: unknown) => {
    console.error(`Pushing walkthrough ${id} failed`, error);
  });
};

export const publishPresses = (rows: ReadonlyArray<PressRow>): void => {
  for (const walkthroughId of new Set(rows.map((row) => row.walkthroughId))) {
    sequelize
      .query<{ userId: string | number }>(
        `SELECT "userId" FROM "sessionWalkthroughs" WHERE "id" = $1`,
        { bind: [walkthroughId], type: QueryTypes.SELECT },
      )
      .then(([owner]) => {
        if (owner !== undefined) {
          publishWalkthroughInBackground(Number(owner.userId), walkthroughId);
        }
      })
      .catch((error: unknown) => {
        console.error(`Pushing walkthrough ${walkthroughId} after a press settled failed`, error);
      });
  }
};

export const listWalkthroughs = async (
  userId: number,
  sessionId: string,
): Promise<Array<WalkthroughView>> => {
  const rows = await walkthroughRows(
    `SELECT ${WALKTHROUGH_COLUMNS} FROM "sessionWalkthroughs"
      WHERE "userId" = $1 AND $2 = ANY("sessionIds") ORDER BY "createdAt", "id"`,
    [userId, sessionId],
  );
  return Promise.all(rows.map(async (row) => walkthroughViewOf(row, await pressesOf(row.id))));
};

export const liveWalkthroughOf = async (
  userId: number,
  sessionId: string,
  runner: Runner & { forUpdate?: boolean } = {},
): Promise<WalkthroughRow | null> => {
  const [row] = await walkthroughRows(
    `SELECT ${WALKTHROUGH_COLUMNS} FROM "sessionWalkthroughs"
      WHERE "userId" = $1 AND "liveSessionId" = $2
      ORDER BY ("state" = 'live') DESC, "createdAt" DESC LIMIT 1${runner.forUpdate === true ? ' FOR UPDATE' : ''}`,
    [userId, sessionId],
    runner,
  );
  return row ?? null;
};

export const saveRulesState = async (
  id: string,
  walkthrough: Walkthrough,
  transaction: Transaction,
): Promise<WalkthroughRow> => {
  const [row] = await walkthroughRows(
    `UPDATE "sessionWalkthroughs"
        SET "state" = $2, "endReason" = $3, "waiting" = $4, "steps" = $5::jsonb, "endedAt" = $6
      WHERE "id" = $1 RETURNING ${WALKTHROUGH_COLUMNS}`,
    [
      id,
      walkthrough.state,
      walkthrough.endReason,
      walkthrough.waiting,
      JSON.stringify(walkthrough.steps),
      walkthrough.endedAt,
    ],
    { transaction },
  );
  if (row === undefined) throw new Error('The walkthrough update returned no row');
  return row;
};
