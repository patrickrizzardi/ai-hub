import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';

/*
 * What an observer keeps (migration 162): one observerSessions row per observer agent and session
 * tree, naming the tree's root and the observer's current session; a cursor per watched session,
 * the id of the last sessionMessages row the observer was shown; and the suggestions it sent, which a
 * fresh observer session starts with so it does not repeat itself.
 */

export interface ObserverKey {
  userId: number;
  observerAgentId: number;
  rootSessionId: string;
}

export interface ObserverRow extends ObserverKey {
  id: number;
  sessionId: string;
}

export const observerRowOf = async (key: ObserverKey): Promise<ObserverRow | null> => {
  const rows = await sequelize.query<ObserverRow>(
    `SELECT "id", "userId", "observerAgentId", "rootSessionId", "sessionId" FROM "observerSessions"
     WHERE "userId" = :userId AND "observerAgentId" = :observerAgentId AND "rootSessionId" = :rootSessionId`,
    { replacements: key, type: QueryTypes.SELECT },
  );
  return rows[0] ?? null;
};

export const observerRowOfSession = async (sessionId: string): Promise<ObserverRow | null> => {
  const rows = await sequelize.query<ObserverRow>(
    `SELECT "id", "userId", "observerAgentId", "rootSessionId", "sessionId" FROM "observerSessions"
     WHERE "sessionId" = :sessionId`,
    { replacements: { sessionId }, type: QueryTypes.SELECT },
  );
  return rows[0] ?? null;
};

export const cursorsOf = async (observerId: number): Promise<Map<string, number>> => {
  const rows = await sequelize.query<{ watchedSessionId: string; lastMessageId: string }>(
    `SELECT "watchedSessionId", "lastMessageId" FROM "observerCursors" WHERE "observerId" = :observerId`,
    { replacements: { observerId }, type: QueryTypes.SELECT },
  );
  return new Map(rows.map((row) => [row.watchedSessionId, Number(row.lastMessageId)]));
};

// Creates the observer's row for its tree, or points an existing one at a new session (a rollover).
export const saveObserverSession = async (
  key: ObserverKey,
  sessionId: string,
  transaction?: Transaction,
): Promise<number> => {
  const [row] = await sequelize.query<{ id: string }>(
    `INSERT INTO "observerSessions" ("userId", "observerAgentId", "rootSessionId", "sessionId")
     VALUES (:userId, :observerAgentId, :rootSessionId, :sessionId)
     ON CONFLICT ("userId", "observerAgentId", "rootSessionId")
     DO UPDATE SET "sessionId" = EXCLUDED."sessionId", "updatedAt" = now()
     RETURNING "id"`,
    {
      replacements: { ...key, sessionId },
      type: QueryTypes.SELECT,
      ...(transaction === undefined ? {} : { transaction }),
    },
  );
  if (row === undefined) throw new Error('The observer row was not written');
  return Number(row.id);
};

// Moves the cursors forward (never back) to the given message ids.
export const saveCursors = async (
  observerId: number,
  cursors: ReadonlyMap<string, number>,
  transaction?: Transaction,
): Promise<void> => {
  for (const [watchedSessionId, lastMessageId] of cursors) {
    await sequelize.query(
      `INSERT INTO "observerCursors" ("observerId", "watchedSessionId", "lastMessageId")
       VALUES (:observerId, :watchedSessionId, :lastMessageId)
       ON CONFLICT ("observerId", "watchedSessionId")
       DO UPDATE SET "lastMessageId" = GREATEST("observerCursors"."lastMessageId", EXCLUDED."lastMessageId")`,
      {
        replacements: { observerId, watchedSessionId, lastMessageId },
        type: QueryTypes.INSERT,
        ...(transaction === undefined ? {} : { transaction }),
      },
    );
  }
};

export const recordSuggestion = async (
  observerId: number,
  targetSessionId: string,
  text: string,
): Promise<void> => {
  await sequelize.query(
    `INSERT INTO "observerSuggestions" ("observerId", "targetSessionId", "text")
     VALUES (:observerId, :targetSessionId, :text)`,
    { replacements: { observerId, targetSessionId, text }, type: QueryTypes.INSERT },
  );
};

export interface SentSuggestion {
  targetSessionId: string;
  text: string;
  createdAt: Date;
}

// How many of the latest suggestions a fresh observer session is reminded of.
const RECAP_SUGGESTIONS = 20;

// The latest suggestions the observer sent, oldest first.
export const recentSuggestionsOf = async (observerId: number): Promise<Array<SentSuggestion>> =>
  (
    await sequelize.query<SentSuggestion>(
      `SELECT "targetSessionId", "text", "createdAt" FROM "observerSuggestions"
       WHERE "observerId" = :observerId ORDER BY "id" DESC LIMIT :limit`,
      { replacements: { observerId, limit: RECAP_SUGGESTIONS }, type: QueryTypes.SELECT },
    )
  ).reverse();
