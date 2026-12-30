import Agent from '../../database/models/Agent';
import type { AgentListView, AgentView } from '../../../shared/validation/Agent';
import {
  cachedPromptTotals,
  measurementsInFlight,
  measurementsSettled,
} from '../claude/context/promptTotalsCache';
import { unwrapNote } from '../notes/errors';
import { oneView } from '../oneView';
import { isAgentLive, onLiveChange } from '../sessions/liveAgents';
import { findAgent, viewsOf } from './agents';
import { hasListener, publishRowUpdated } from './rowUpdated';

export const statusOf = (
  agentId: number,
  prompt: { tokens: number; complete: boolean } | undefined,
): Pick<AgentListView, 'live' | 'promptTokens' | 'promptComplete'> => ({
  live: isAgentLive(agentId),
  promptTokens: prompt?.tokens ?? 0,
  promptComplete: prompt?.complete ?? false,
});

export const withStatus = async (
  userId: number,
  views: Array<AgentView>,
): Promise<Array<AgentListView>> => {
  const totals = unwrapNote(await cachedPromptTotals(userId, views, Date.now(), 'background'));
  const listed = views.map((view) => ({ ...view, ...statusOf(view.id, totals.get(view.id)) }));
  const pending = listed.filter(({ promptComplete }) => !promptComplete).map(({ id }) => id);
  if (pending.length > 0 && measurementsInFlight()) pushWhenMeasured(userId, pending);
  return listed;
};

const awaitingMeasurement = new Map<number, Set<number>>();

const pushWhenMeasured = (userId: number, agentIds: Array<number>): void => {
  const waiting = awaitingMeasurement.get(userId);
  if (waiting !== undefined) {
    for (const id of agentIds) waiting.add(id);
    return;
  }
  const ids = new Set(agentIds);
  awaitingMeasurement.set(userId, ids);
  measurementsSettled()
    .then(async () => {
      awaitingMeasurement.delete(userId);
      await pushAgents(userId, [...ids]);
    })
    .catch((error: unknown) => {
      awaitingMeasurement.delete(userId);
      console.error('Pushing the measured prompt totals failed', error);
    });
};

export const findAgentListView = async (userId: number, id: number): Promise<AgentListView> =>
  oneView(
    async (agents) => withStatus(userId, agents),
    await findAgent(userId, id),
    () => new Error(`Agent ${id} has no list view`),
  );

export const pushAgents = async (userId: number, agentIds: Array<number>): Promise<void> => {
  if (agentIds.length === 0 || !hasListener(userId)) return;
  const agents = await Agent.findAll({ where: { id: agentIds, userId } });
  for (const row of await withStatus(userId, await viewsOf(agents))) {
    publishRowUpdated(userId, { type: 'rowUpdated', kind: 'agent', row });
  }
};

const pushing = new Map<number, boolean>();

const pushLiveness = async (userId: number, agentId: number): Promise<void> => {
  if (pushing.has(agentId)) {
    pushing.set(agentId, true);
    return;
  }
  try {
    do {
      pushing.set(agentId, false);
      await pushAgents(userId, [agentId]);
    } while (pushing.get(agentId) === true);
  } finally {
    pushing.delete(agentId);
  }
};

const onLiveChanged = (userId: number, agentId: number): void => {
  pushLiveness(userId, agentId).catch((error: unknown) => {
    console.error(`Pushing the status of agent ${agentId} failed`, error);
  });
};

export const watchLiveAgents = (): void => {
  onLiveChange(onLiveChanged);
};
