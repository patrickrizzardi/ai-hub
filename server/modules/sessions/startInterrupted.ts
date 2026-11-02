import type { SessionEvent } from '../../../shared/validation/SessionEvent';
import { takeSender } from '../claude/sessionStore';
import { INTERRUPT_NOTE_BLOCK } from './interruptNote';
import { startAfterStop } from './turns';
import type { OnSent, StartTurn, StoppedTurn } from './turns';

/*
 * The turn that follows an interrupt, started once the stopped turn has ended (dispatch.ts, step 3
 * of its header).
 */

type Emit = (event: SessionEvent) => void;

export interface NextTurn {
  sessionId: string;
  userId: number;
  agentId: number;
  // the message as the agent receives it, rules appended; null for an interrupt with no text
  text: string | null;
  start: StartTurn;
  emit: Emit;
  onSent: OnSent | undefined;
  from: string | null;
}

/*
 * Starts the turn that follows an interrupt (step 3 of the header): the note only when the stop
 * landed, then what the stopped turn left undelivered, then the message when there is one. An
 * interrupt with no text and nothing undelivered starts no turn: the stop stands alone.
 */
export const startInterrupted = (
  { cancelled, undelivered }: StoppedTurn,
  { sessionId, userId, agentId, text, start, emit, onSent, from }: NextTurn,
): 'started' | 'stopped' => {
  if (cancelled) emit({ type: 'turnInterrupted', sessionId });
  // the carried messages are blocks of the new turn's first message, which has one sender
  const carriedFrom = undelivered.map((message) => takeSender(message.id));
  if (text === null && undelivered.length === 0) return 'stopped';
  const texts = [
    ...(cancelled ? [INTERRUPT_NOTE_BLOCK] : []),
    ...undelivered.map((message) => message.text),
    ...(text === null ? [] : [text]),
  ];
  const [only] = texts;
  startAfterStop(
    {
      sessionId,
      userId,
      agentId,
      onSent,
      from: text === null ? (carriedFrom.at(-1) ?? null) : from,
    },
    texts.length === 1 && only !== undefined ? only : texts,
    start,
    undelivered.map((message) => message.id),
  );
  return 'started';
};
