import Agent from '../../database/models/Agent';
import type { AgentListView, AgentView } from '../../../shared/validation/Agent';
import {
  cachedPromptTotals,
  measurementsInFlight,
  measurementsSettled,
} from '../claude/context/promptTotalsCache';
import { unwrapNote } from '../notes/errors';
import { isAgentLive, onLiveChange } from '../sessions/liveAgents';
import { findAgent, viewsOf } from './agents';
import { hasListener, publishRowUpdated } from './rowUpdated';

/*
 * What a client shows about an agent beyond what is stored on it (AgentStatusSchema in
 * shared/validation/Agent.ts): whether it has a running session, and the tokens it sends before
 * its first message, each worked out here when the row is sent, so a list of agents costs no
 * request per agent. A row that leaves the server through the list, a save, the bulk save or a
 * rowUpdated push goes through withStatus.
 *
 * The prompt totals are the context breakdown's own (contextBreakdown.ts, promptTotals), fed from
 * reads made once for all the agents, so the list's figure and the agent's GET never differ. A
 * row never waits for a token measurement: what is not measured yet is started and the row says
 * promptComplete false; when the measurements in flight have settled, the rows still pending are
 * pushed again (pushWhenMeasured).
 *
 * A row's status changes with no save: an agent goes live or idle, and a count lands. Both are
 * pushed as a rowUpdated message to the owner (pushAgents; the live flip through watchLiveAgents,
 * which the app wires at start), so the list stays current without a refetch.
 */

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
  // a failed notes read is thrown as the database's own error, which the route's onError logs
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

export const findAgentListView = async (userId: number, id: number): Promise<AgentListView> => {
  const [view] = await withStatus(userId, [await findAgent(userId, id)]);
  if (view === undefined) throw new Error(`Agent ${id} has no list view`);
  return view;
};

// Sends the owner these agents' rows as they are now, one rowUpdated each. An agent deleted since
// has nothing to send. Reads the agents once and totals them together, and reads nothing when the
// owner has no client connected.
export const pushAgents = async (userId: number, agentIds: Array<number>): Promise<void> => {
  if (agentIds.length === 0 || !hasListener(userId)) return;
  const agents = await Agent.findAll({ where: { id: agentIds, userId } });
  for (const row of await withStatus(userId, await viewsOf(agents))) {
    publishRowUpdated(userId, { type: 'rowUpdated', kind: 'agent', row });
  }
};

// Agents whose live flag changed and whose row is being read or sent, with whether it changed
// again meanwhile. A flip that comes while the row is being read is read once more after, so the
// last row sent is never older than the last flip, however the reads finish.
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

// A push that fails is logged: the client reads the list again on load and on every reconnect
// (.claude/rules/transport-and-state.md).
const onLiveChanged = (userId: number, agentId: number): void => {
  pushLiveness(userId, agentId).catch((error: unknown) => {
    console.error(`Pushing the status of agent ${agentId} failed`, error);
  });
};

// Pushes an agent's row when it goes live or idle; safe to call more than once.
export const watchLiveAgents = (): void => {
  onLiveChange(onLiveChanged);
};
