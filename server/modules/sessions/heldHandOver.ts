import { endAllHold, pausedAll } from './allHold';
import { forgetHeld } from './heldStore';
import { isHeld, releaseHold } from './holdRules';
import type { Release } from './holdRules';
import { holding } from './holdState';
import type { Held, Hold } from './holdState';
import { countsChanged } from './turnCounts';
import { running } from './turnRegistry';
import { register, sayHeld, sendHeld } from './turns';

export interface Released {
  count: number;
  started: boolean;
}

const handOver = (sessionId: string, hold: Hold): Released => {
  if (hold.next === null && hold.held.length > 0) {
    throw new Error(`Session ${sessionId} holds restored messages with no way to start their turn`);
  }
  holding.delete(sessionId);
  countsChanged(hold.userId);
  const count = hold.held.length;
  if (hold.next === null || count === 0) return { count, started: false };
  const entry = running.get(sessionId);
  const left: Array<Held> = [];
  for (const message of hold.held) {
    if (entry === undefined || left.length > 0 || !sendHeld(entry, message)) left.push(message);
  }
  const handed = hold.held.map(({ id }) => id);
  const last = left.at(-1);
  if (last === undefined) {
    forgetHeld(sessionId, handed);
    return { count, started: false };
  }
  if (entry !== undefined && left[0] !== undefined && !('text' in left[0])) {
    throw new Error(`Session ${sessionId} holds a message for a new turn while its turn runs`);
  }
  const blocks = left.flatMap((message) => {
    if ('text' in message) return [message.text];
    return typeof message.prompt === 'string' ? [message.prompt] : message.prompt;
  });
  const [only] = blocks;
  const { start, owner, resume } = hold.next;
  for (const message of left) sayHeld(message);
  register({ ...owner, from: last.from }, start, {
    prompt: blocks.length === 1 && typeof only === 'string' ? only : blocks,
    resume,
    carried: left.flatMap((message) =>
      'text' in message ? [message.id] : [...message.carried, message.id],
    ),
  });
  forgetHeld(sessionId, handed);
  return { count, started: true };
};

export const releaseDeliveries = (sessionId: string, by: Release): Released => {
  const hold = holding.get(sessionId);
  if (hold === undefined) return { count: 0, started: false };
  hold.flags = releaseHold(hold.flags, by);
  if (isHeld(hold.flags) || pausedAll(hold.userId)) {
    countsChanged(hold.userId);
    return { count: 0, started: false };
  }
  return handOver(sessionId, hold);
};

export const resumeAllDeliveries = (userId: number): Array<{ sessionId: string } & Released> => {
  endAllHold(userId);
  const released: Array<{ sessionId: string } & Released> = [];
  for (const [sessionId, hold] of [...holding]) {
    if (hold.userId !== userId) continue;
    hold.flags = releaseHold(hold.flags, 'ownerWide');
    if (isHeld(hold.flags)) continue;
    released.push({ sessionId, ...handOver(sessionId, hold) });
  }
  return released;
};
