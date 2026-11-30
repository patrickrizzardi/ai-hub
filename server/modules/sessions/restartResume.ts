import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Session from '../../database/models/Session';
import { hubSettings } from '../settings/hubSettings';
import { seatCapsOf } from '../org/reach';
import { coveredByAllHold } from './allHold';
import { sendHubMessage } from './dispatch';
import { receiverDispatcher } from './handover';
import { restartCarryOn } from './holdInterrupt';
import { isHeld } from './holdRules';
import { reservePlaces } from './places';
import { reportTo } from './reports';
import { restartCutSessions } from './runLog';
import { holdFlagsOf } from './turns';

/*
 * What a hub restart does with the sessions whose run it cut (runLog.ts reconcileRuns): every one
 * that was running and is not held starts one new run by itself, carrying the restart's carry-on
 * message (holdInterrupt.ts restartCarryOn), so it goes on from its transcript with no button
 * pressed. A held one (the owner's Pause, Pause all, a lead's hold) is not started: heldRestore.ts
 * gave it the carry-on, to be delivered by its Resume. The message goes the way a hub message does
 * (dispatch.ts sendHubMessage), which also holds it if a hold lands first, so a held session is
 * never started.
 *
 * Which sessions: only the runs the restart cut, those still open at start; a run that ended before
 * (finished, failed, stopped, cancelled, interrupted) closed its row as it ended and is not one. A
 * retired session is left alone, as heldRestore.ts leaves it: the owner cleared it, and a hand-off
 * retires the session it replaces. A session whose agent or project is gone cannot run: it is
 * logged and skipped, never failing the start. A verifier session is restarted like any other: it
 * still owes its verdict, and nothing else ends its open round.
 *
 * The width limit and the seat's cap are kept as a dispatch keeps them (places.ts reservePlaces):
 * the sessions start one at a time, each taking a place until its run counts as running. A session
 * that finds none, because the limit or a cap was lowered since the run it lost, is logged and left
 * idle, as a dispatch or a resume that finds none is refused.
 *
 * The report a restarted session owes its dispatcher: reports.ts keeps who is owed it in process
 * memory, which the restart emptied. restoreCutDispatchers sets it again from the database, for the
 * session's parent, when the parent sent it its latest message and no run of the session has ended
 * since (a run that ended settled the session and spent the report). Held sessions get it too, for
 * the report that follows their Resume. The report then goes as any does, once.
 */

// The sessions of these ids, a candidate each, with the facts the rules above read.
interface Cut {
  id: string;
  userId: number;
  agentId: number | null;
  retired: boolean;
}

const cutSessions = async (): Promise<Array<Cut>> => {
  const cut = restartCutSessions();
  if (cut.size === 0) return [];
  const rows = await Session.findAll({
    where: { id: [...cut.keys()] },
    attributes: ['id', 'userId', 'agentId', 'retired'],
  });
  return rows.flatMap(({ id, userId, agentId, retired }) =>
    userId === null ? [] : [{ id, userId, agentId, retired }],
  );
};

// The cut sessions whose parent sent their latest message and has had no report since: a run of the
// session that ended on its own (not cut by a restart, not interrupted) after that message settled
// the session. A handed-over session is left out: handover.ts restores its own.
const OWING_SQL = `
  SELECT "child"."id", "child"."userId", "child"."parentSessionId"
  FROM "sessions" AS "child"
  CROSS JOIN LATERAL (
    SELECT max("message"."createdAt") AS "at"
    FROM "sessionMessages" AS "message"
    WHERE "message"."sessionId" = "child"."id" AND "message"."subpath" = ''
      AND "message"."fromSessionId" = "child"."parentSessionId"
  ) AS "latest"
  WHERE "child"."id" IN (:sessionIds) AND "child"."parentSessionId" IS NOT NULL
    AND NOT "child"."handedOver" AND NOT "child"."retired" AND "latest"."at" IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM "runs" AS "run"
      WHERE "run"."sessionId" = "child"."id" AND "run"."endedAt" > "latest"."at"
        AND COALESCE("run"."errorKind", '') <> 'restart'
        AND COALESCE("run"."outcome", '') <> 'interrupted'
    )`;

interface Owing {
  id: string;
  userId: string | number;
  parentSessionId: string;
}

/*
 * Gives each cut session its dispatcher back (see the header), before the app can start any run; how
 * many it restored. O(cut sessions) time and memory, one query.
 */
export const restoreCutDispatchers = async (): Promise<number> => {
  const sessionIds = [...restartCutSessions().keys()];
  if (sessionIds.length === 0) return 0;
  const owing = await sequelize.query<Owing>(OWING_SQL, {
    replacements: { sessionIds },
    type: QueryTypes.SELECT,
  });
  for (const { id, userId, parentSessionId } of owing) {
    reportTo(id, receiverDispatcher(Number(userId), parentSessionId));
  }
  return owing.length;
};

const isHeldNow = (sessionId: string, userId: number): boolean =>
  isHeld(holdFlagsOf(sessionId)) || coveredByAllHold(sessionId, userId);

export interface Resumed {
  started: number;
  // the sessions left as they were, each with why, for the log
  left: Array<{ sessionId: string; why: string }>;
}

/*
 * Starts the run of every cut session that is not held (see the header), once the app can start
 * runs. Never throws: a session that cannot start is in `left` and logged, the rest go on.
 * O(cut sessions) time, one at a time.
 */
export const resumeCutSessions = async (): Promise<Resumed> => {
  const resumed: Resumed = { started: 0, left: [] };
  const left = (sessionId: string, why: string): void => {
    resumed.left.push({ sessionId, why });
    console.warn(`Session ${sessionId} was not started again after the restart: ${why}`);
  };
  const sessions = (await cutSessions()).filter(({ retired }) => !retired);
  const { maxRunningSessions } = await hubSettings();
  for (const { id, userId, agentId } of sessions) {
    if (isHeldNow(id, userId)) continue;
    let release = (): void => undefined;
    try {
      const seat =
        agentId === null ? undefined : (await seatCapsOf(userId, [agentId])).get(agentId);
      if (seat === undefined) {
        left(id, 'its agent is gone');
        continue;
      }
      release = await reservePlaces(userId, seat, maxRunningSessions);
      await sendHubMessage(userId, id, restartCarryOn().join('\n\n'), null);
      resumed.started += 1;
    } catch (error) {
      left(id, error instanceof Error ? error.message : String(error));
    } finally {
      release();
    }
  }
  return resumed;
};
