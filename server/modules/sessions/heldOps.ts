import { endAllHold, pausedAll } from './allHold';
import { heldDropped } from './heldDropped';
import { failQueuedAfterDrop } from './queuedDelivery';
import { isHeld, NO_HOLDS, placeHold, releaseHold } from './holdRules';
import type { Holder, Release } from './holdRules';
import { EMPTY_HOLD, holdOf, holding } from './holdState';
import { forgetAllHeld, persistHeld } from './heldStore';
import type { Held, NextStart } from './holdState';
import { sessionChanged } from './holdWake';
import { isBusy } from './sessionBusy';
import { countsChanged } from './turnCounts';
import { forgetWords } from './turnWords';

export const holdDeliveries = (sessionId: string, userId: number, by: Holder): void => {
  const hold = holding.get(sessionId);
  if (hold === undefined) {
    holding.set(sessionId, {
      ...EMPTY_HOLD,
      held: [],
      userId,
      flags: placeHold(NO_HOLDS, by),
    });
  } else {
    hold.flags = placeHold(hold.flags, by);
  }
  sessionChanged(sessionId);
  countsChanged(userId);
};

export const dropHeld = (sessionId: string, by: Release): number => {
  const hold = holding.get(sessionId);
  if (hold === undefined) return 0;
  hold.flags = releaseHold(hold.flags, by);
  const stillHeld = isHeld(hold.flags) || pausedAll(hold.userId);
  const keepsMessages = by === 'killByAgent' && stillHeld;
  const dropped = keepsMessages ? 0 : hold.held.length;
  if (!keepsMessages) {
    for (const message of hold.held) {
      forgetWords([message.id, ...('carried' in message ? message.carried : [])]);
    }
    hold.held = [];
    hold.next = null;
    forgetAllHeld(sessionId);
    failQueuedAfterDrop(sessionId);
  }
  if (!stillHeld) holding.delete(sessionId);
  countsChanged(hold.userId);
  if (!keepsMessages && !isBusy(sessionId)) heldDropped(sessionId);
  return dropped;
};

export const holdAheadAfterRestart = (
  sessionId: string,
  userId: number,
  blocks: Array<string>,
): boolean => {
  const hold = holdOf(sessionId, userId);
  if (hold === undefined) return false;
  const entry: Held = {
    id: crypto.randomUUID(),
    prompt: blocks,
    carried: [],
    from: null,
    startsFirstTurn: false,
  };
  hold.held.unshift(entry);
  persistHeld({ sessionId, userId }, entry, true);
  countsChanged(userId);
  return true;
};

export const restoreHold = (
  sessionId: string,
  userId: number,
  stored: ReadonlyArray<Held>,
): void => {
  const flags = holding.get(sessionId)?.flags ?? NO_HOLDS;
  holding.set(sessionId, { held: [...stored], next: null, userId, flags });
  countsChanged(userId);
};

export const giveStarter = (sessionId: string, next: Omit<NextStart, 'resume'>): void => {
  const hold = holding.get(sessionId);
  if (hold === undefined) return;
  hold.next = { ...next, resume: !hold.held.some((held) => held.startsFirstTurn) };
};

export const forgetRestoredHold = (sessionId: string): void => {
  const hold = holding.get(sessionId);
  if (hold === undefined) return;
  holding.delete(sessionId);
  countsChanged(hold.userId);
};

export const dropAllHeld = (userId: number): number => {
  endAllHold(userId);
  countsChanged(userId);
  let dropped = 0;
  for (const [sessionId, hold] of [...holding]) {
    if (hold.userId === userId) dropped += dropHeld(sessionId, 'killByOwner');
  }
  return dropped;
};
