import type { Turn } from '../claude/execute';

/*
 * The turns running in this process, by session id: at most one per session. A message for a
 * session whose turn is still running is folded into it (Turn.send); otherwise it starts a new
 * turn. Process memory, so a restart forgets them; the turns themselves die with the process too.
 *
 * deliver is synchronous from the lookup to the registration, so two messages for one session can
 * never start two turns. When a turn ends with messages the model never received, they are
 * delivered again the same way, unless the turn was cancelled, which drops them with it.
 */

const running = new Map<string, Turn>();

// Starts a turn of the session with this first message: resume false only for a session's very
// first turn, which creates its transcript.
export type StartTurn = (text: string, resume: boolean) => Turn;

export const runningTurn = (sessionId: string): Turn | undefined => running.get(sessionId);

// Returns where the message went: into the running turn ('sent') or a turn it started.
export const deliver = (
  sessionId: string,
  text: string,
  start: StartTurn,
  resume: boolean,
): 'sent' | 'started' => {
  const current = running.get(sessionId);
  if (current !== undefined && current.send(text) !== null) return 'sent';
  const turn = start(text, resume);
  running.set(sessionId, turn);
  const settle = (): void => {
    if (running.get(sessionId) === turn) running.delete(sessionId);
  };
  // the runner has already emitted the error event when done rejects
  turn.done.then((result) => {
    settle();
    if (result.cancelled) return;
    for (const message of result.undelivered) deliver(sessionId, message.text, start, true);
  }, settle);
  return 'started';
};
