import type { SessionEvent } from '../../../shared/validation/SessionEvent';
import { noteMessageDelivered } from './questions';
import { noteActivity } from './reports';
import { senderOf, userWords } from './transcript';
import { takeWords } from './turns';

export type Emit = (event: SessionEvent) => void;

// The message a messageDelivered reports, as a reloaded transcript shows it (transcript.ts): its
// words without the hub's wrapping or the rules block, and its sender. Nothing for a message whose
// words were not kept (turns.ts takeWords).
const withWords = (
  event: Extract<SessionEvent, { type: 'messageDelivered' }>,
): Extract<SessionEvent, { type: 'messageDelivered' }> => {
  const kept = takeWords(event.id);
  if (kept === undefined) return event;
  const { text, fromHub } = userWords([kept.text]);
  return { ...event, text, from: senderOf(kept.from, fromHub) };
};

// Every event a session streams also marks it active, for the hub's agent_status, and a delivered
// message may be a question an agent asked it (questions.ts). A delivered message goes out with its
// words, so a page that did not send it shows it as the model takes it; those words are the
// message as it was handed over, so they are scrubbed of the user's secret values (`redact`,
// secrets/redact.ts) like the rest of the turn's events.
export const noting =
  (emit: Emit, redact: (event: SessionEvent) => SessionEvent): Emit =>
  (event) => {
    noteActivity(event.sessionId);
    if (event.type === 'messageDelivered') {
      noteMessageDelivered(event.id);
      emit(redact(withWords(event)));
      return;
    }
    emit(event);
  };
