import type { HubToolName } from '../../../shared/validation/Claude';
import { startTurn } from '../claude/execute';
import type { HubToolSet } from '../claude/tools';
import { findAgent } from '../library/agents';
import { unwrapNote } from '../notes/errors';
import { haikuPicker } from '../relevance/haikuPicker';
import type { RulePicker } from '../relevance/picker';
import { continuedStarter, gone } from './continuedStarter';
import type { StarterProvider } from './heldRestore';
import { hubAttachOf } from './hubAttach';
import type { HubContext } from './hubOps';
import { libraryKindOf, readLibrary, refreshSeat, sessionGranted } from './libraryDelivery';
import { ownedSession } from './sessions';
import { sessionPlace } from './sessionPlace';
import type { Runner } from './turnStarter';

/*
 * The starter of the turn that delivers messages a restart brought back (heldRestore.ts), for a
 * session with no turn of its own to copy it from: built from the session's row, agent and library
 * as they stand now, the way dispatch.ts continueSession builds one for a message, and with the
 * hub's own attach, as any hub message gets (dispatch.ts deliverHubMessage). The hub tools are
 * dispatch.ts's, passed in because they dispatch through it.
 */
type HubToolsOf = (
  granted: Array<HubToolName>,
  context: Omit<HubContext, 'dispatch' | 'hubMessage' | 'limits'>,
  runner: Runner,
  picker: RulePicker,
) => Promise<HubToolSet | null>;

export const restoredStarterWith =
  (hubToolsOf: HubToolsOf): StarterProvider =>
  async (userId, sessionId, firstText) => {
    const session = await ownedSession(userId, sessionId);
    const { agentId } = session;
    if (agentId === null) throw gone();
    const agent = await findAgent(userId, agentId);
    if ((await sessionPlace(userId, agentId, session)) === null) throw gone();
    const consult = session.mode === 'consult';
    const observe = session.mode === 'observe';
    const library = unwrapNote(
      await readLibrary(agent, userId, libraryKindOf(session.mode), session.projectId),
    );
    const { lineContext, rows } = library;
    const granted = unwrapNote(
      await sessionGranted(library.granted, { userId, sessionId, agentId, consult, observe }),
    );
    await refreshSeat(session, granted, lineContext);
    const start = await continuedStarter(
      {
        userId,
        session,
        agent,
        lineContext,
        rows,
        attach: hubAttachOf,
        titleFallback: firstText,
        hubTools: async () =>
          hubToolsOf(
            granted,
            { userId, sessionId, agentId, attach: hubAttachOf },
            startTurn,
            haikuPicker,
          ),
      },
      startTurn,
    );
    return { start, owner: { sessionId, userId, agentId } };
  };
