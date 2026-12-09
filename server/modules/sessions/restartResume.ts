import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Session from '../../database/models/Session';
import { HubToolError } from '../claude/tools/contract';
import { hubSettings } from '../settings/hubSettings';
import { seatCapsOf } from '../org/reach';
import { coveredByAllHold } from './allHold';
import { sendHubMessage } from './dispatch';
import { receiverDispatcher } from './handover';
import { liveEndStored } from './handedOff';
import { flushed } from './heldStore';
import { restartCarryOn } from './holdInterrupt';
import { isHeld } from './holdRules';
import { reservePlaces } from './places';
import { reportTo } from './reports';
import { restartCutSessions } from './runLog';
import { holdAheadAfterRestart, holdFlagsOf, onCountsChange } from './turns';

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
 * that finds none (the limit or a cap is lower than the runs the restart cut, or full) is kept, and
 * tried again whenever a run ends and frees a place (turns.ts onCountsChange), until every one has
 * started or been dropped: retired, held since (its carry-on is held for Resume), or its agent gone.
 * Each starts once: a session leaves the list as its attempt succeeds or is dropped.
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
  await Promise.all(
    owing.map(async ({ id, userId, parentSessionId }) => {
      reportTo(id, receiverDispatcher(Number(userId), await liveEndStored(parentSessionId)));
    }),
  );
  return owing.length;
};

const isHeldNow = (sessionId: string, userId: number): boolean =>
  isHeld(holdFlagsOf(sessionId)) || coveredByAllHold(sessionId, userId);

export interface Resumed {
  started: number;
  // the sessions left as they were, each with why, for the log
  left: Array<{ sessionId: string; why: string }>;
  // the sessions that found no place under the running limit or their seat's cap, which start as
  // places free up (see the header); not counted in started or left
  waiting: Array<string>;
}

// The cut sessions that found no place and are still to start, in the order they were tried.
const waiting = new Map<string, Cut>();

const warnNotStarted = (sessionId: string, why: string): void => {
  console.warn(`Session ${sessionId} was not started again after the restart: ${why}`);
};

type Attempt = { kind: 'started' } | { kind: 'wait' } | { kind: 'left'; why: string };

/*
 * One try at starting a cut session that no hold stops: it takes its places, then sends the
 * carry-on. 'wait' only when reservePlaces refuses (limit or seat cap full); any other failure is
 * 'left'. Never throws.
 */
const attemptStart = async (
  { id, userId, agentId }: Cut,
  maxRunningSessions: number,
): Promise<Attempt> => {
  let release = (): void => undefined;
  try {
    const seat = agentId === null ? undefined : (await seatCapsOf(userId, [agentId])).get(agentId);
    if (seat === undefined) return { kind: 'left', why: 'its agent is gone' };
    try {
      release = await reservePlaces(userId, seat, maxRunningSessions);
    } catch (error) {
      if (error instanceof HubToolError) return { kind: 'wait' };
      throw error;
    }
    await sendHubMessage(userId, id, restartCarryOn().join('\n\n'), null);
    return { kind: 'started' };
  } catch (error) {
    return { kind: 'left', why: error instanceof Error ? error.message : String(error) };
  } finally {
    release();
  }
};

// The user's waiting sessions are being tried; a change that lands meanwhile asks for another pass.
const draining = new Map<number, 'again' | 'running'>();

// A waiting session a hold has covered since: it is handed the carry-on through the hold, ahead of
// what it holds and stored like any held message, as heldRestore.ts does for a held cut session, so
// its Resume starts it once (a dropped session would sit idle for good). Never throws.
const holdCarryOn = async ({ id, userId }: Cut): Promise<void> => {
  try {
    if (!holdAheadAfterRestart(id, userId, restartCarryOn())) return;
    await flushed(id);
    console.warn(`Session ${id} was held while it waited; the restart carry-on waits for Resume`);
  } catch (error) {
    console.error(`Holding the restart carry-on of session ${id} failed`, error);
  }
};

/*
 * A place freed or a hold changed for the user: tries each of its waiting sessions once, in order.
 * A session that is retired or whose agent is gone since, is dropped; one that a hold now covers is dropped
 * too, its carry-on held for Resume (holdCarryOn); one that still finds no place stays. Never throws.
 * O(waiting sessions) time per pass.
 */
const drainWaiting = async (userId: number): Promise<void> => {
  if (draining.has(userId)) {
    draining.set(userId, 'again');
    return;
  }
  draining.set(userId, 'running');
  try {
    do {
      draining.set(userId, 'running');
      for (const cut of [...waiting.values()].filter((entry) => entry.userId === userId)) {
        if (!waiting.has(cut.id)) continue;
        const row = await Session.findByPk(cut.id, { attributes: ['retired', 'agentId'] });
        if (row === null || row.retired) {
          waiting.delete(cut.id);
          continue;
        }
        if (isHeldNow(cut.id, userId)) {
          waiting.delete(cut.id);
          await holdCarryOn(cut);
          continue;
        }
        const { maxRunningSessions } = await hubSettings();
        const attempt = await attemptStart({ ...cut, agentId: row.agentId }, maxRunningSessions);
        if (attempt.kind === 'wait') continue;
        waiting.delete(cut.id);
        if (attempt.kind === 'started') {
          console.warn(`Session ${cut.id} was started again after the restart, as a place freed`);
        } else warnNotStarted(cut.id, attempt.why);
      }
    } while (draining.get(userId) === 'again');
  } catch (error) {
    console.error('Starting the waiting sessions the restart cut off failed', error);
  } finally {
    draining.delete(userId);
  }
};

// drainWaiting without waiting for it; its failure is logged, as it catches its own.
const drainSoon = (userId: number): void => {
  drainWaiting(userId).catch((error: unknown) => {
    console.error('Starting the waiting sessions the restart cut off failed', error);
  });
};

// Registered with the first session that waits: every end of a run frees its place through this
// (turns.ts onCountsChange), so the next waiting session starts then.
let listening = false;
const startOnFreedPlaces = (): void => {
  if (listening) return;
  listening = true;
  onCountsChange((userId) => {
    if ([...waiting.values()].some((entry) => entry.userId === userId)) drainSoon(userId);
  });
};

/*
 * Starts the run of every cut session that is not held (see the header), once the app can start
 * runs. Never throws: a session that cannot start is in `left` and logged, the rest go on; one
 * that finds no place is in `waiting` and starts as places free up.
 * O(cut sessions) time, one at a time.
 */
export const resumeCutSessions = async (): Promise<Resumed> => {
  const resumed: Resumed = { started: 0, left: [], waiting: [] };
  const sessions = (await cutSessions()).filter(({ retired }) => !retired);
  const { maxRunningSessions } = await hubSettings();
  for (const cut of sessions) {
    if (isHeldNow(cut.id, cut.userId)) continue;
    const attempt = await attemptStart(cut, maxRunningSessions);
    if (attempt.kind === 'started') resumed.started += 1;
    else if (attempt.kind === 'left') {
      resumed.left.push({ sessionId: cut.id, why: attempt.why });
      warnNotStarted(cut.id, attempt.why);
    } else {
      waiting.set(cut.id, cut);
      resumed.waiting.push(cut.id);
      console.warn(`Session ${cut.id} waits for a place to start again after the restart`);
    }
  }
  if (waiting.size > 0) {
    startOnFreedPlaces();
    // a place may have freed while the rest were being tried
    for (const userId of new Set([...waiting.values()].map((entry) => entry.userId))) {
      drainSoon(userId);
    }
  }
  return resumed;
};
