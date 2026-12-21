import { persistHeld } from './heldStore';
import type { Held, Hold, NextStart } from './holdState';
import { countsChanged } from './turnCounts';

export const keep = (hold: Hold, message: Held, next: NextStart, ahead = false): string => {
  if (ahead) hold.held.unshift(message);
  else hold.held.push(message);
  hold.next = { ...next, resume: !hold.held.some((held) => held.startsFirstTurn) };
  persistHeld({ sessionId: next.owner.sessionId, userId: hold.userId }, message, ahead);
  countsChanged(hold.userId);
  return message.id;
};
