import type { Turn, TurnPrompt, TurnResult } from '../claude/execute';

/*
 * The turns running in this process, by session id: at most one per session. A message for a
 * session whose turn is still running is folded into it (Turn.send); otherwise it starts a new
 * turn. Process memory, so a restart forgets them; the turns themselves die with the process too.
 *
 * deliver is synchronous from the lookup to the registration, so two messages for one session can
 * never start two turns. When a turn ends with messages the model never received, they are
 * delivered again the same way, unless the turn was cancelled, which drops them with it, or an
 * interrupt stopped it (stopTurn), which hands them to the interrupt to carry into the next turn.
 */

const running = new Map<string, Turn>();

// Turns an interrupt has stopped: their undelivered messages are the interrupt's, not deliver's.
const stopped = new WeakSet<Turn>();

// Starts a turn of the session with this first message: resume false only for a session's very
// first turn, which creates its transcript. carried: the ids of earlier messages the first message
// holds, reported delivered when it starts (claude/execute.ts).
export type StartTurn = (prompt: TurnPrompt, resume: boolean, carried?: Array<string>) => Turn;

export const runningTurn = (sessionId: string): Turn | undefined => running.get(sessionId);

// The first message of a turn, how the turn is resumed, and the ids it carries (StartTurn).
interface Opening {
  prompt: TurnPrompt;
  resume: boolean;
  carried: Array<string>;
}

const register = (
  sessionId: string,
  start: StartTurn,
  { prompt, resume, carried }: Opening,
): void => {
  const turn = start(prompt, resume, carried);
  running.set(sessionId, turn);
  const settle = (): void => {
    if (running.get(sessionId) === turn) running.delete(sessionId);
  };
  // the runner has already emitted the error event when done rejects
  turn.done.then((result) => {
    settle();
    if (result.cancelled || stopped.has(turn)) return;
    for (const message of result.undelivered) deliver(sessionId, message.text, start, true);
  }, settle);
};

// Returns where the message went: into the running turn ('sent') or a turn it started.
export const deliver = (
  sessionId: string,
  text: string,
  start: StartTurn,
  resume: boolean,
): 'sent' | 'started' => {
  const current = running.get(sessionId);
  if (current !== undefined && current.send(text) !== null) return 'sent';
  register(sessionId, start, { prompt: text, resume, carried: [] });
  return 'started';
};

export interface StoppedTurn {
  // false when the turn ended on its own before the stop reached it, or failed
  cancelled: boolean;
  // the send() messages it never delivered, in the order they were sent
  undelivered: TurnResult['undelivered'];
}

/*
 * Stops the session's running turn for an interrupt and resolves once it has ended, with what it
 * left undelivered; null when no turn is running. The turn's own clean-up then leaves those
 * messages alone, so the interrupt is the only one to deliver them (startAfterStop), whether the
 * stop landed or the turn finished first. A turn that fails resolves with nothing undelivered: its
 * error event has gone out and its pending messages went with it, as for any failed turn.
 */
export const stopTurn = (sessionId: string): Promise<StoppedTurn> | null => {
  const turn = running.get(sessionId);
  if (turn === undefined) return null;
  stopped.add(turn);
  turn.cancel();
  return turn.done.then(
    ({ cancelled, undelivered }) => ({ cancelled, undelivered }),
    () => ({ cancelled: false, undelivered: [] }),
  );
};

/*
 * Starts the turn that follows a stopTurn. The caller holds the session's order (dispatch.ts), the
 * stopped turn has left the map before stopTurn resolves (its clean-up is registered first), and
 * that clean-up starts nothing, so no turn can be running here; one that is would mean two turns
 * on one session, so it throws instead of starting a second.
 */
export const startAfterStop = (
  sessionId: string,
  prompt: TurnPrompt,
  start: StartTurn,
  carried: Array<string>,
): void => {
  if (running.has(sessionId)) {
    throw new Error(`Session ${sessionId} has a running turn after an interrupt stopped it`);
  }
  register(sessionId, start, { prompt, resume: true, carried });
};
