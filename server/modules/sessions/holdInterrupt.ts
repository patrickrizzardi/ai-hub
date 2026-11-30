import { PROMPT_TAGS } from '../claude/promptTags';
import { hubAttachOf } from './hubAttach';
import type { Holder } from './holdRules';
import { startInterrupted } from './startInterrupted';
import { atToolBoundary } from './toolCalls';
import { coveredByAllHold } from './allHold';
import { holdSession, isPaused, runningStarter, runningTurn, stopTurn } from './turns';

/*
 * Ends a session's running step for a Pause or a Stop and leaves what it did not deliver held, the
 * way an interrupting message does (turns.ts stopTurn, startInterrupted), when the session is held
 * already: no new run starts, so the interrupt's follow-up turn is registered into the hold, ahead
 * of what was held while the step was being stopped. The hub message that tells the agent what
 * happened is the session's first message on resume, with a line to carry on from where it
 * stopped; a turn that ended on its own before the stop reached it was not cut short and gets
 * neither. Used by Pause all and Stop all (pauseAll.ts) and by every per-agent Pause and Stop
 * (controls.ts, pause.ts).
 *
 * What the note says depends on what was done and who did it: a Stop cut a step (a command
 * running was killed part-way, text being written is gone), a Pause ended the step at a tool call's
 * end and cut nothing. Hub text, so it names the owner or the lead, never an agent.
 */

export type HoldVerb = 'pause' | 'stop';

const WHO: Record<Holder, string> = { owner: 'The owner', agent: 'The agent that leads you' };

const noteOf = (verb: HoldVerb, by: Holder): string =>
  verb === 'stop'
    ? `${WHO[by]} stopped you and the hub interrupted your previous step. A command that was running was killed part-way and may have left partial changes, even if its result says it was rejected; text you were still writing was discarded. Check the state before you continue.`
    : `${WHO[by]} paused you, and the hub ended your previous step after its last tool call finished. Nothing was cut off: every tool call you made has its result. Carry on from there.`;

const carryOnOf = (verb: HoldVerb, by: Holder): string =>
  `${WHO[by]} ${verb === 'stop' ? 'stopped' : 'paused'} you while you were in the middle of a step, and has now resumed you. Carry on from where you stopped.`;

/*
 * The two blocks a held session's first message on resume starts with when a hub restart cut its
 * run (heldRestore.ts): what happened, as the hub's note, and the line to carry on, the same pair
 * an interrupt holds (interrupt below). A restart kills the process, so what a Stop says holds: a
 * command that was running may have left partial changes, and text being written is gone.
 */
export const restartCarryOn = (): Array<string> => [
  `<${PROMPT_TAGS.hubNote}>\nThe hub restarted and ended your previous step. A command that was running was killed part-way and may have left partial changes, even if its result says it was rejected; text you were still writing was discarded. Check the state before you continue.\n</${PROMPT_TAGS.hubNote}>`,
  'The hub restarted while you were in the middle of a step, and you have now been resumed. Carry on from where you stopped.',
];

const interrupting = new Map<string, Promise<boolean>>();

// The interrupt itself; interruptAndHold shares one per session.
const interrupt = async (
  sessionId: string,
  verb: HoldVerb,
  by: Holder,
  onStopping?: () => void,
): Promise<boolean> => {
  const starter = runningStarter(sessionId);
  const stopping = stopTurn(sessionId);
  if (starter === undefined || stopping === null) return false;
  // The session stays busy until the follow-up is registered into the hold, so the gap between the
  // stopped turn and the held one is no settle: it would report the cut run as the session's result
  // (reports.ts), and the run that follows on resume would report again.
  const endGap = holdSession(sessionId);
  try {
    onStopping?.();
    const stopped = await stopping;
    const cut = stopped.cancelled && stopped.unopened === undefined;
    startInterrupted(stopped, {
      ...starter.owner,
      text: cut ? carryOnOf(verb, by) : null,
      start: starter.start,
      emit: hubAttachOf(sessionId),
      onSent: undefined,
      from: null,
      note: `<${PROMPT_TAGS.hubNote}>\n${noteOf(verb, by)}\n</${PROMPT_TAGS.hubNote}>`,
      ahead: true,
    });
  } finally {
    endGap();
  }
  return true;
};

/*
 * Interrupts the session's running turn (nothing when none runs), holding what it left; true when a
 * turn was running. `onStopping` is called synchronously once the stop is under way, before the
 * turn has ended, so a caller can show the session as being stopped. Resolves once the turn has
 * ended and the follow-up is registered into the hold.
 */
export const interruptAndHold = async (
  sessionId: string,
  verb: HoldVerb,
  by: Holder,
  onStopping?: () => void,
): Promise<boolean> => {
  // A second request for a turn already being interrupted (a repeated press, a Pause on an agent
  // and on the lead above it) joins the first, so the turn is cut and its follow-up registered once.
  const underway = interrupting.get(sessionId);
  if (underway !== undefined) return underway;
  const work = interrupt(sessionId, verb, by, onStopping);
  const settled = (): void => {
    interrupting.delete(sessionId);
  };
  interrupting.set(sessionId, work);
  work.then(settled, settled);
  return work;
};

/*
 * Pause (and a Stop's "let this finish"): the session's running step ends once its running tool call
 * does, holding what is left, losing nothing (see the header). A run with no tool call open ends at its
 * next tool call's end; a run that ends on its own first is simply held. Nothing when no turn runs.
 * The interrupt happens only if the session is still held then (a release meanwhile cancels it). The
 * session must be held already, so nothing new starts while it waits.
 */
export const pauseAtToolBoundary = (sessionId: string, userId: number, by: Holder): void => {
  if (runningTurn(sessionId) === undefined) return;
  atToolBoundary(
    sessionId,
    () => {
      if (!isPaused(sessionId) && !coveredByAllHold(sessionId, userId)) return;
      interruptAndHold(sessionId, 'pause', by).catch((error: unknown) => {
        console.error(`Pausing session ${sessionId} at its tool boundary failed`, error);
      });
    },
    { atEnd: false },
  );
};
