import { lookupInList, nameText } from '../artifacts/logic/nameLookup';
import { useAgents, useProjects } from '../library/api/queries';
import { dispatcherOf } from '../org/running/sessionTrees';
import { useSessionsByIds } from './api/boundedReads';
import type { SessionView } from './api/types';

/**
 * Agent and project names for the session rows given; a loading agent reads "Loading the agent…",
 * and an unread or deleted one says so. The sessions above the rows are read by id, which is where a
 * hand-over's receiver and a dispatcher are found.
 */
export const useNames = (
  rows: ReadonlyArray<SessionView> = [],
): {
  agentName: (session: SessionView) => string;
  projectName: (session: SessionView) => string;
  /** The agent a handed-over session is with: the receiver's agent, else "an agent"; null if not handed over. */
  handedToName: (session: SessionView) => string | null;
  /** The agent that dispatched a session, when that session is read and is not handed over; else null. */
  dispatchedByName: (session: SessionView) => string | null;
} => {
  const agents = useAgents();
  const projects = useProjects();
  const known =
    useSessionsByIds(
      rows.flatMap((row) => (row.parentSessionId === null ? [] : [row.parentSessionId])),
    ).data ?? [];
  const knownById = new Map(known.map((candidate) => [candidate.id, candidate]));
  const agentNameOf = (session: SessionView): string => {
    if (session.agentId === null) {
      return 'deleted agent';
    }
    return nameText(
      lookupInList(agents, session.agentId, (agent) => agent.name, 'deleted agent'),
      'agent',
    );
  };
  return {
    handedToName: (session) => {
      if (session.handedTo === null) {
        return null;
      }
      const receiver = known.find((candidate) => candidate.id === session.handedTo);
      return receiver === undefined ? 'an agent' : agentNameOf(receiver);
    },
    // a handed-over session's dispatcher is its receiver, which `handedTo` already names
    dispatchedByName: (session) => {
      const dispatcher = session.handedTo === null ? dispatcherOf(session, knownById) : undefined;
      return dispatcher === undefined ? null : agentNameOf(dispatcher);
    },
    agentName: agentNameOf,
    projectName: (session) => {
      if (session.noProject) {
        return 'no project';
      }
      if (session.projectId === null) {
        return 'deleted project';
      }
      return projects.data?.find((project) => project.id === session.projectId)?.name ?? 'project';
    },
  };
};
