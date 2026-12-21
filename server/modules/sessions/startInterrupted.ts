import type { SessionEvent } from '../../../shared/validation/SessionEvent';
import { takeSender } from '../claude/sessionStore';
import type { Message } from '../claude/turnInput';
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
  // the message as the agent receives it, rules appended, with its images; null for an interrupt
  // with no text or images
  text: Message | null;
  start: StartTurn;
  emit: Emit;
  onSent: OnSent | undefined;
  from: string | null;
  // the hub's note put before what the cut-short turn left, in place of the one for a new message
  note?: string;
  // hold the new turn's message ahead of what the session already holds (turns.ts Delivery.ahead)
  ahead?: boolean;
}

/*
 * Starts the turn that follows an interrupt (step 3 of the header): the note only when the stop
 * cut a step short, then what the stopped turn left undelivered, then the message when there is
 * one. A turn stopped before its agent was spawned cut nothing short (the model never saw it), so
 * it gets no note and no turnInterrupted; its first message, blocks and carried ids as they were,
 * leads what is carried. An interrupt with no text and nothing undelivered starts no turn: the stop
 * stands alone.
 */
export const startInterrupted = (
  stopped: StoppedTurn,
  {
    sessionId,
    userId,
    agentId,
    text,
    start,
    emit,
    onSent,
    from,
    note = INTERRUPT_NOTE_BLOCK,
    ahead = false,
  }: NextTurn,
): 'started' | 'stopped' => {
  const { cancelled, leftoversDropped } = stopped;
  const unopened = leftoversDropped ? undefined : stopped.unopened;
  const undelivered = leftoversDropped ? [] : stopped.undelivered;
  const cut = cancelled && stopped.unopened === undefined;
  if (cut) emit({ type: 'turnInterrupted', sessionId });
  // the carried messages are blocks of the new turn's first message, which has one sender
  const carriedFrom = [
    ...(unopened === undefined ? [] : [takeSender(unopened.id)]),
    ...undelivered.map((message) => takeSender(message.id)),
  ];
  if (text === null && unopened === undefined && undelivered.length === 0) return 'stopped';
  const opening = unopened === undefined ? [] : [unopened.prompt].flat();
  const texts = [
    ...(cut ? [note] : []),
    ...opening,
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
      ahead,
      from: text === null ? (carriedFrom.at(-1) ?? null) : from,
    },
    texts.length === 1 && typeof only === 'string' ? only : texts,
    start,
    [
      ...(unopened === undefined ? [] : [...unopened.carried, unopened.id]),
      ...undelivered.map((message) => message.id),
    ],
  );
  return 'started';
};
