import Session from '../../database/models/Session';
import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps } from '../claude/tools/contract';
import { agentNameOf } from '../observers/names';
import { observerRowOfSession, recordSuggestion } from '../observers/store';
import { treeSessionsOf } from '../observers/tree';
import { observedReach } from '../org/reach';
import { liveEndStored } from './handedOff';
import { suggestionMessage } from './hubMessageObserver';
import { publishObserversChanged, publishSessionUpdated } from './sessions';

const WATCHED_MODES: ReadonlyArray<string> = ['work', 'brief'];

const refuse = (message: string): HubToolError => new HubToolError(message);

export const suggestOps = (
  caller: HubCaller & { agentId: number },
  hubMessage: (to: string, text: string, fromSessionId: string | null) => Promise<void>,
): Pick<HubOps, 'suggest'> => ({
  suggest: async (targetSessionId, text) => {
    const { userId, sessionId } = caller;
    const own = await Session.findOne({ where: { id: sessionId, userId }, attributes: ['mode'] });
    if (own?.mode !== 'observe') {
      throw refuse('only an observer session can suggest.');
    }
    const row = await observerRowOfSession(sessionId);
    if (row === null) {
      throw refuse(
        'this is not the current observer session of its tree: no suggestion can go from it.',
      );
    }
    const tree = await treeSessionsOf(userId, row.rootSessionId);
    if (!tree.some((member) => member.id === targetSessionId)) {
      throw refuse(`session ${targetSessionId} is not in the tree you observe.`);
    }
    const liveId = await liveEndStored(targetSessionId);
    const live = tree.find((member) => member.id === liveId);
    const { targets } = await observedReach(userId, row.observerAgentId);
    const watched = targets.find(({ agentId }) => agentId === live?.agentId);
    if (live === undefined || watched === undefined || !WATCHED_MODES.includes(live.mode)) {
      throw refuse(
        `session ${targetSessionId} is not one of an agent your seat observes: ${targets.map(({ name }) => name).join(', ') || 'none'}.`,
      );
    }
    const observerName = await agentNameOf(userId, row.observerAgentId);
    await hubMessage(liveId, suggestionMessage({ name: observerName, sessionId }, text), sessionId);
    await recordSuggestion(row.id, liveId, text);
    publishSessionUpdated(userId, liveId);
    publishObserversChanged(userId, row.rootSessionId);
    return { sessionId: liveId, agentName: watched.name };
  },
});
