import Session from '../../database/models/Session';
import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps } from '../claude/tools/contract';
import { LibraryError } from '../library/errors';
import type { SessionView } from '../../../shared/validation/Session';
import type { Handoff } from './replacementHandoff';
import { stillGranted } from './hubGrant';
import { runningTurn } from './turns';

/*
 * The hub operation behind hand_off (claude/tools/handOff.ts), bound to the calling session: it hands
 * that one session's work to a successor (handOff.ts handOffSession) and then ends the step that
 * called it. Never another session: the session is the bound caller's, not the model's.
 *
 * The step ends the way worktree_create's does (hubGitContext.ts moveSoon): on a zero-delay timer,
 * so the handler has returned and its answer is on its way, and only if that same turn is still
 * running, since a turn the owner stopped needs nothing more. It cancels the turn and sends nothing:
 * moveSession's message to the old id would bring the retired session back (dispatch.ts), and the
 * successor already runs. A hand-off whose successor was made but whose first run failed to start
 * stands, so its step ends too; a refusal that made no hand-off leaves the step running.
 *
 * handOffSession is handed in by the transport (setHandOffSession, transport/app.ts) and not
 * imported: handOff.ts imports dispatch.ts, which imports this file through hubOpsElsewhere.ts, so an
 * import here is a cycle (the way dispatch.ts hands moveSession to the git ops).
 */

type HandOffSession = (userId: number, sessionId: string, handoff: Handoff) => Promise<SessionView>;

let handOffTo: HandOffSession | null = null;

export const setHandOffSession = (handOff: HandOffSession): void => {
  handOffTo = handOff;
};

// Stops the session's running turn once the call that asked for it has answered.
const endStepSoon = (sessionId: string): void => {
  const calling = runningTurn(sessionId);
  if (calling === undefined) return;
  setTimeout(() => {
    if (runningTurn(sessionId) === calling) calling.cancel();
  }, 0);
};

const handedOff = async (userId: number, sessionId: string): Promise<boolean> => {
  const row = await Session.findOne({
    attributes: ['replacedBySessionId'],
    where: { id: sessionId, userId },
  });
  return (row?.replacedBySessionId ?? null) !== null;
};

export const handOffOps = (caller: HubCaller & { agentId: number }): Pick<HubOps, 'handOff'> => ({
  handOff: async (handoff) => {
    await stillGranted(caller, 'mcp__hub__hand_off');
    const { userId, sessionId } = caller;
    if (handOffTo === null) throw new Error('hand_off was served before the transport set it up');
    try {
      const successor = await handOffTo(userId, sessionId, handoff);
      endStepSoon(sessionId);
      return { sessionId: successor.id };
    } catch (error) {
      if (!(error instanceof LibraryError)) throw error;
      if (await handedOff(userId, sessionId)) endStepSoon(sessionId);
      throw new HubToolError(error.message);
    }
  },
});
