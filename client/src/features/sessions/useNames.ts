import { useAgents, useProjects } from '../library/api/queries';
import { dispatcherOf } from '../org/running/sessionTrees';
import { useAllSessions } from './api/queries';
import type { SessionView } from './api/types';

/** Agent and project names for a session row; a loading or deleted one reads as a plain word. */
export const useNames = (): {
  agentName: (session: SessionView) => string;
  projectName: (session: SessionView) => string;
  /** The agent a handed-over session is with: the receiver's agent, else "an agent"; null if not handed over. */
  handedToName: (session: SessionView) => string | null;
  /** The agent that dispatched a session, when that session is among `known` and is not handed over; else null. */
  dispatchedByName: (session: SessionView) => string | null;
  /** Every session the user has, which the receiver of a hand-over is found in. */
  known: ReadonlyArray<SessionView>;
} => {
  const agents = useAgents();
  const projects = useProjects();
  const every = useAllSessions();
  const known = every.data ?? [];
  const knownById = new Map(known.map((candidate) => [candidate.id, candidate]));
  const agentNameOf = (session: SessionView): string => {
    if (session.agentId === null) {
      return 'deleted agent';
    }
    return agents.data?.find((agent) => agent.id === session.agentId)?.name ?? 'agent';
  };
  return {
    known,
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
