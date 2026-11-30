import type { UUID } from 'node:crypto';
import { textOf } from '../claude/turnInput';
import type { Message, TurnPrompt } from '../claude/turnInput';
import { coveredByAllHold } from './allHold';
import { holdingParty, isHeld, NO_HOLDS } from './holdRules';
import type { HoldFlags } from './holdRules';
import type { Owned, StartTurn } from './turns';

/*
 * The hold of each session the hub holds messages for (turns.ts says when and how): what it holds,
 * in order, how to start the turn that delivers it, and the holds that stand on the session. Kept
 * apart from turns.ts, which changes the state, so the questions the pause code and the bar ask of
 * it live in one place. Process memory; heldStore.ts keeps a copy of the held messages in the
 * database.
 */

/*
 * One message held for a paused session, under the id its sender was told and with who sent it:
 * one text taken while the session's turn ran (sendInto, holdNudge), which can still go into that
 * turn, or a message that would have started a turn (register), with its blocks (an interrupt's has
 * several) and the earlier ids it carries. startsFirstTurn: it would have started the session's very
 * first turn, so the turn that delivers it creates the transcript instead of resuming it.
 */
export type Held =
  | { id: UUID; text: Message; from: string | null; startsFirstTurn: boolean }
  | {
      id: string;
      prompt: TurnPrompt;
      carried: Array<string>;
      from: string | null;
      startsFirstTurn: boolean;
    };

// How the turn that delivers held messages is started: the latest starter seen for the session,
// its owner, and resume false only when a held message would have started its very first turn.
export interface NextStart {
  start: StartTurn;
  owner: Owned;
  resume: boolean;
}

// A paused session's hold: what it holds, in order, and how to start the turn that delivers it
// (null until it holds something).
export interface Hold {
  held: Array<Held>;
  next: NextStart | null;
  userId: number;
  // the holds set on this session itself (pause.ts), each by whoever set it (holdRules.ts). Neither
  // set means the hold exists only because the owner-wide hold covers the session (allHold.ts); such a
  // hold is made when a message first has to be held, and ends with the owner-wide hold
  flags: HoldFlags;
  // the positions the held messages are stored under (heldStore.ts): the lowest taken and the highest,
  // so a message held ahead of the rest takes one below and any other one above, and none is renumbered
  lowest: number;
  highest: number;
}

// A hold with nothing held yet (positions: the first message held takes 1, one held ahead takes 0).
export const EMPTY_HOLD = { next: null, lowest: 1, highest: 0 } as const;

export const holding = new Map<string, Hold>();

// The hold a message for this session goes into: its own, or, while the owner-wide hold covers it,
// one made now, so a covered session first reached under the hold is held too; none when nothing
// holds it.
export const holdOf = (sessionId: string, userId: number): Hold | undefined => {
  const existing = holding.get(sessionId);
  if (existing !== undefined || !coveredByAllHold(sessionId, userId)) return existing;
  const made: Hold = { ...EMPTY_HOLD, held: [], userId, flags: NO_HOLDS };
  holding.set(sessionId, made);
  return made;
};

// How many messages the paused session holds; 0 for a session that is not paused.
export const heldCount = (sessionId: string): number => holding.get(sessionId)?.held.length ?? 0;

// Paused on its own (pause.ts), by either holder; the owner-wide hold (pausedAll) is not counted.
export const isPaused = (sessionId: string): boolean => {
  const hold = holding.get(sessionId);
  return hold !== undefined && isHeld(hold.flags);
};

// Whether the owner holds the session: his own hold on it, or the owner-wide hold when it covers it. A
// hold only an agent set is not the owner's (holdRules.ts).
export const heldByOwner = (sessionId: string): boolean => {
  const hold = holding.get(sessionId);
  return (
    hold !== undefined &&
    holdingParty(hold.flags, coveredByAllHold(sessionId, hold.userId)) === 'owner'
  );
};

// The session's own holds as they stand (holdRules.ts); none for a session not paused on its own.
export const holdFlagsOf = (sessionId: string): HoldFlags =>
  holding.get(sessionId)?.flags ?? NO_HOLDS;

// How many messages the user's sessions hold in all, whichever pause holds them.
export const heldCountOf = (userId: number): number => {
  let total = 0;
  for (const hold of holding.values()) if (hold.userId === userId) total += hold.held.length;
  return total;
};

// The user's sessions held only by the owner-wide hold (not also paused on their own), each with how
// many messages it holds, in the order they were first held (pauseAll.ts). O(held sessions) time.
export const heldByPauseAll = (userId: number): Array<{ sessionId: string; waiting: number }> => {
  const held: Array<{ sessionId: string; waiting: number }> = [];
  for (const [sessionId, hold] of holding) {
    if (hold.userId === userId && !isHeld(hold.flags)) {
      held.push({ sessionId, waiting: hold.held.length });
    }
  }
  return held;
};

// A session paused on its own, with how many messages it holds and by whom (holdRules.ts).
export interface OwnPaused extends HoldFlags {
  sessionId: string;
  waiting: number;
}

// The user's sessions paused on their own (pause.ts), the owner-wide hold aside, each with how many
// messages it holds. O(held sessions) time.
export const heldByOwnPause = (userId: number): Array<OwnPaused> => {
  const held: Array<OwnPaused> = [];
  for (const [sessionId, hold] of holding) {
    if (hold.userId === userId && isHeld(hold.flags)) {
      held.push({ sessionId, waiting: hold.held.length, ...hold.flags });
    }
  }
  return held;
};

// The ids of the user's sessions that hold something: a hold of their own or at least one message
// held for the owner-wide hold (controlsPreview.ts). O(held sessions) time.
export const heldSessionIds = (userId: number): Array<string> => {
  const ids: Array<string> = [];
  for (const [sessionId, hold] of holding) {
    if (hold.userId === userId && (isHeld(hold.flags) || hold.held.length > 0)) ids.push(sessionId);
  }
  return ids;
};

const firstTextOf = (entry: Held): string => {
  if ('text' in entry) return textOf(entry.text);
  const [block] = typeof entry.prompt === 'string' ? [entry.prompt] : entry.prompt;
  return block === undefined ? '' : textOf(block);
};

// The restored holds that hold messages and cannot start their turn yet, of one user or of all.
export const holdsWithoutStarter = (
  userId?: number,
): Array<{ sessionId: string; userId: number; firstText: string }> =>
  [...holding].flatMap(([sessionId, hold]) => {
    const [first] = hold.held;
    if (first === undefined || hold.next !== null) return [];
    if (userId !== undefined && hold.userId !== userId) return [];
    return [{ sessionId, userId: hold.userId, firstText: firstTextOf(first) }];
  });
