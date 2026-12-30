import type { Query } from '@anthropic-ai/claude-agent-sdk';

// How long a cancelled turn gets to wind down on its own before the process is killed. A kill ends
// the stream without a result message, so no usage row is written for it.
const CANCEL_GRACE_MS = 10_000;

export interface TurnControl {
  // asks the agent to stop; the turn then ends with a cancelled result
  cancel: () => void;
  // aborted by the first cancel(), at once: what the turn waits for before its agent is spawned
  // (its services' start) stops waiting on it (claude/stopBeforeSpawn.ts)
  signal: AbortSignal;
  // hands over the query once it exists
  attach: (query: Query) => void;
  // the turn's first message has started, so an interrupt now stops it; sends one if cancel() came
  // first
  arm: () => void;
  // the turn is over: later cancels do nothing and the kill timer is cleared
  finish: () => void;
  isFinished: () => boolean;
  isCancelRequested: () => boolean;
}

/*
 * Cancellation of one turn. interrupt() is the clean stop: the stream still yields a result, so
 * usage is recorded. If the agent has not wound down after CANCEL_GRACE_MS, the turn's
 * AbortController kills it, which yields no result.
 *
 * The interrupt is sent only once the turn's first message has started (arm). One sent earlier,
 * while the CLI is still starting up and has not taken the message, is lost: the live run saw a
 * cancel a second after a turn began leave the turn to run to its end. A cancel before then is
 * held and sent the moment the message starts; the backstop still kills a turn whose first message
 * never reports starting.
 */
export const createTurnControl = (abort: AbortController): TurnControl => {
  let query: Query | null = null;
  let requested = false;
  let armed = false;
  let finished = false;
  let backstop: ReturnType<typeof setTimeout> | null = null;
  const stopped = new AbortController();

  const interrupt = (): void => {
    if (query !== null && armed) query.interrupt().catch(() => undefined);
  };
  const cancel = (): void => {
    if (requested || finished) return;
    requested = true;
    stopped.abort(new Error('The turn was stopped'));
    interrupt();
    backstop = setTimeout(() => {
      abort.abort();
    }, CANCEL_GRACE_MS);
  };
  const attach = (q: Query): void => {
    query = q;
  };
  const arm = (): void => {
    if (armed) return;
    armed = true;
    if (requested && !finished) interrupt();
  };
  const finish = (): void => {
    finished = true;
    if (backstop !== null) clearTimeout(backstop);
  };
  return {
    cancel,
    signal: stopped.signal,
    attach,
    arm,
    finish,
    isFinished: () => finished,
    isCancelRequested: () => requested,
  };
};
