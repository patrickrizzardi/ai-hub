import Session from '../../database/models/Session';
import { HubToolError } from '../claude/tools/contract';
import type { SeatCap } from '../org/reach';
import { runningCount, runningSessionIds } from './turns';
import { escapePromptText } from '../notes/promptText';

/*
 * The places a run takes before it starts: one under the user's width limit on running agents, and
 * one under its seat's cap (maxRunning in the org chart). A dispatch takes them (hubOps.ts) and so
 * does the resume of a paused session whose held messages start a run (pause.ts). Both are counted
 * in process memory until the run counts as running, so two reservations never take the last place.
 */

// Dispatches that will start a run and have not yet, per user.
const starting = new Map<number, number>();

// Synchronous from the count to the increment, so two dispatches cannot both take the last place.
const reserveRun = (userId: number, maxRunningSessions: number): (() => void) => {
  const inFlight = starting.get(userId) ?? 0;
  const running = runningCount(userId) + inFlight;
  if (running >= maxRunningSessions) {
    throw new HubToolError(
      `${running} of your agents are already running, the most allowed at once (${maxRunningSessions}). Wait for some to finish, then dispatch the rest.`,
    );
  }
  starting.set(userId, inFlight + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (starting.get(userId) ?? 1) - 1;
    if (left === 0) starting.delete(userId);
    else starting.set(userId, left);
  };
};

// Dispatches of a seat's definition that will start a run and have not yet, by user and agent.
const seatStarting = new Map<string, number>();
// The tail of each seat's reservations, so one runs at a time (see reserveSeat).
const seatLocks = new Map<string, Promise<void>>();

const withSeatLock = async <T>(key: string, work: () => Promise<T>): Promise<T> => {
  const result = (seatLocks.get(key) ?? Promise.resolve()).then(work);
  const settled = (): void => undefined;
  const tail: Promise<void> = result.then(settled, settled).then(() => {
    if (seatLocks.get(key) === tail) seatLocks.delete(key);
  });
  seatLocks.set(key, tail);
  return result;
};

/*
 * Takes a place under the seat's cap, or refuses when it is full. The running sessions and the
 * dispatches in flight are read together, before the one await, so a dispatch that moves from in
 * flight to running meanwhile is counted once; the lock keeps the next reservation of the seat
 * from reading until this one has counted itself in.
 */
const reserveSeat = async (userId: number, seat: SeatCap): Promise<() => void> => {
  const { maxRunning } = seat;
  if (maxRunning === null) return (): void => undefined;
  const key = `${userId}:${seat.agentId}`;
  return withSeatLock(key, async () => {
    const ids = runningSessionIds(userId);
    const inFlight = seatStarting.get(key) ?? 0;
    const running =
      inFlight +
      (ids.length === 0
        ? 0
        : await Session.count({ where: { userId, agentId: seat.agentId, id: ids } }));
    if (running >= maxRunning) {
      throw new HubToolError(
        `${running} sessions of ${escapePromptText(seat.name)} are already running, the most its seat in the org chart allows at once (${maxRunning}). Wait for one to finish, then dispatch again.`,
      );
    }
    seatStarting.set(key, (seatStarting.get(key) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (seatStarting.get(key) ?? 1) - 1;
      if (left === 0) seatStarting.delete(key);
      else seatStarting.set(key, left);
    };
  });
};

// A place under the seat's cap and the user's width limit, both or neither; the release frees both.
export const reservePlaces = async (
  userId: number,
  seat: SeatCap,
  maxRunningSessions: number,
): Promise<() => void> => {
  const releaseSeat = await reserveSeat(userId, seat);
  try {
    const releaseRun = reserveRun(userId, maxRunningSessions);
    return () => {
      releaseRun();
      releaseSeat();
    };
  } catch (error) {
    releaseSeat();
    throw error;
  }
};
