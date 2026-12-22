import type { Sendable } from '../logic/upload';
import type { SessionActions } from '../useSessionActions';
import { clearStuckNote, peekStuckNote } from './stuckNotes';

export const sendFromBox = (
  actions: Pick<SessionActions, 'send' | 'sendStuck'>,
  sessionId: string,
  text: string,
  attached: Sendable | undefined,
): boolean => {
  const note = peekStuckNote(sessionId);
  if (note === undefined) {
    return actions.send(sessionId, text, attached);
  }
  const on = { walkthroughId: note.walkthroughId, stepKey: note.stepKey };
  const sent = actions.sendStuck(sessionId, { on, shown: note.label }, text, attached);
  if (sent) {
    clearStuckNote(sessionId);
  }
  return sent;
};
