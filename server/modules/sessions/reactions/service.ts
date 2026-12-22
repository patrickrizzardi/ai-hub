import { UniqueConstraintError } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../../database/models';
import {
  ReactionAddBodySchema,
  REACTION_RETIRED_MESSAGE,
} from '../../../../shared/validation/Reaction';
import type { ReactionAddBody } from '../../../../shared/validation/Reaction';
import { TurnError } from '../../claude';
import { LibraryError } from '../../library';
import { dispatch } from '../dispatch';
import { hubAttachOf } from '../hubAttach';
import { ownedSession } from '../sessions';
import { ReactionError } from './errors';
import { messageRecorded } from '../queuedDelivery';
import { recordAddMessage, recordRemovalMessage } from './messages';
import {
  REACTION_COLUMNS,
  activeReaction,
  insertReaction,
  listReactions,
  publishReaction,
  reactionRows,
  readReaction,
} from './store';
import type { ReactionRow } from './store';
import { quoteOfTarget } from './target';
import { reactionAddedText, reactionRemovedText } from './wording';

interface Handover {
  userId: number;
  sessionId: string;
  text: string;
  onMessage: (messageId: string) => void;
}

interface Added {
  row: ReactionRow;
  created: boolean;
}

const refuseRetired = async (userId: number, sessionId: string): Promise<void> => {
  const session = await ownedSession(userId, sessionId);
  if (session.retired) {
    throw new ReactionError(REACTION_RETIRED_MESSAGE, 'conflict', 'sessionRetired');
  }
};

const noSuchReaction = (): ReactionError => new ReactionError('No such reaction', 'notFound');

const ownedReaction = async (userId: number, id: string): Promise<ReactionRow> => {
  const row = await readReaction(userId, id);
  if (row === null) throw noSuchReaction();
  return row;
};

const shownMessage = (error: unknown): string | null =>
  error instanceof LibraryError || error instanceof TurnError ? error.message : null;

const handedOver = async ({
  userId,
  sessionId,
  text,
  onMessage,
}: Handover): Promise<string | null> => {
  const handed: { messageId: string | null } = { messageId: null };
  try {
    await dispatch({
      userId,
      sessionId,
      text,
      skipRelevance: true,
      revive: true,
      attach: hubAttachOf,
      onSent: ({ id }) => {
        handed.messageId = id;
        onMessage(id);
      },
    });
  } catch (error) {
    if (handed.messageId === null) throw error;
    console.error(
      'A reaction was handed to the agent, then the hand-over reported an error',
      error,
    );
  }
  return handed.messageId;
};

const markFailed = async (row: ReactionRow, failure: string): Promise<void> => {
  const [failed] = await reactionRows(
    `UPDATE "sessionReactions" SET "state" = 'failed', "failure" = $2
      WHERE "id" = $1 AND "state" = 'queued' RETURNING ${REACTION_COLUMNS}`,
    [row.id, failure],
  );
  if (failed !== undefined) publishReaction(failed);
};

const sendAdded = async (userId: number, row: ReactionRow): Promise<ReactionRow> => {
  try {
    const text = reactionAddedText(row.emoji, row.targetKind, row.quote);
    const handover = { userId, sessionId: row.sessionId, text };
    const messageId = await handedOver({
      ...handover,
      onMessage: (id) => recordAddMessage(row.id, id),
    });
    if (messageId !== null) await messageRecorded(messageId);
  } catch (error) {
    const shown = shownMessage(error);
    if (shown === null) console.error('Handing a reaction to the agent failed', error);
    await markFailed(row, shown ?? 'Something went wrong');
  }
  return (await readReaction(userId, row.id)) ?? row;
};

export const listSessionReactions = async (
  userId: number,
  sessionId: string,
): Promise<Array<ReactionRow>> => {
  await ownedSession(userId, sessionId);
  return listReactions(userId, sessionId);
};

const insertOrFind = async (
  userId: number,
  sessionId: string,
  body: ReactionAddBody,
  quote: string,
): Promise<Added> => {
  try {
    return { row: await insertReaction({ userId, sessionId, quote, ...body }), created: true };
  } catch (error) {
    if (!(error instanceof UniqueConstraintError)) throw error;
    const existing = await activeReaction(sessionId, body.targetKind, body.targetId, body.emoji);
    if (existing === null) throw error;
    return { row: existing, created: false };
  }
};

export const addReaction = async (
  userId: number,
  sessionId: string,
  input: unknown,
): Promise<Added> => {
  const body = v.parse(ReactionAddBodySchema, input);
  await refuseRetired(userId, sessionId);
  const existing = await activeReaction(sessionId, body.targetKind, body.targetId, body.emoji);
  if (existing !== null) return { row: existing, created: false };
  const quote = await quoteOfTarget(userId, sessionId, body.targetKind, body.targetId);
  const added = await insertOrFind(userId, sessionId, body, quote);
  if (!added.created) return added;
  publishReaction(added.row);
  return { row: await sendAdded(userId, added.row), created: true };
};

const unclaimRemoval = async (id: string): Promise<void> => {
  await sequelize.query(
    `UPDATE "sessionReactions" SET "removedAt" = NULL, "removalMessageId" = NULL WHERE "id" = $1`,
    { bind: [id] },
  );
};

const claimRemoval = async (userId: number, id: string): Promise<ReactionRow | null> => {
  const [claimed] = await reactionRows(
    `UPDATE "sessionReactions" SET "removedAt" = now()
      WHERE "id" = $1 AND "userId" = $2 AND "removedAt" IS NULL
     RETURNING ${REACTION_COLUMNS}`,
    [id, userId],
  );
  return claimed ?? null;
};

const tellAgentOfRemoval = async (userId: number, row: ReactionRow): Promise<void> => {
  const text = reactionRemovedText(row.emoji, row.targetKind, row.quote);
  try {
    const messageId = await handedOver({
      userId,
      sessionId: row.sessionId,
      text,
      onMessage: (id) => recordRemovalMessage(row.id, id),
    });
    if (messageId !== null) await messageRecorded(messageId);
  } catch (error) {
    await unclaimRemoval(row.id);
    const shown = shownMessage(error);
    if (shown === null) throw error;
    throw new ReactionError(shown, 'conflict');
  }
};

export const removeReaction = async (userId: number, id: string): Promise<ReactionRow> => {
  const row = await ownedReaction(userId, id);
  await refuseRetired(userId, row.sessionId);
  if (row.removedAt !== null) return row;
  const claimed = await claimRemoval(userId, id);
  if (claimed === null) return ownedReaction(userId, id);
  if (claimed.state !== 'failed') await tellAgentOfRemoval(userId, claimed);
  const fresh = await ownedReaction(userId, id);
  publishReaction(fresh);
  return fresh;
};

export const retryReaction = async (userId: number, id: string): Promise<ReactionRow> => {
  const row = await ownedReaction(userId, id);
  await refuseRetired(userId, row.sessionId);
  const [queued] = await reactionRows(
    `UPDATE "sessionReactions" SET "state" = 'queued', "failure" = NULL, "messageId" = NULL
      WHERE "id" = $1 AND "userId" = $2 AND "state" = 'failed' AND "removedAt" IS NULL
     RETURNING ${REACTION_COLUMNS}`,
    [id, userId],
  );
  if (queued === undefined) {
    throw new ReactionError(
      row.removedAt === null
        ? 'This reaction was not marked as not delivered, so it is not sent again'
        : 'This reaction was removed, so it is not sent again',
      'conflict',
    );
  }
  publishReaction(queued);
  return sendAdded(userId, queued);
};
