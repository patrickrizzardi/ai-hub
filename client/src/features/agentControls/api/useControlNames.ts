import type { ControlsSession } from '@shared/validation/AgentControls';

import { useAgents } from '../../library/api/queries';
import { useSessionsByIds } from '../../sessions/api/boundedReads';
import type { AgentLabel } from '../logic/holds';

export interface ControlNames {
  /** "Planner #31"; "agent #31" while the agent's record is not loaded or was deleted. */
  readonly agentLabel: AgentLabel;
  /** The agent's name alone, for a title. */
  readonly agentName: (agentId: number) => string;
  /** The session's task title; "Untitled session" when it has none or is not loaded. */
  readonly taskOf: (sessionId: string) => string;
  /** The label of the agent that leads this session; null for a session with no lead. */
  readonly leadLabelOf: (session: ControlsSession) => string | null;
  /** The leads above a session, nearest first, as labels: those who can release an agent's hold. */
  readonly leadLabelsAbove: (sessionId: string) => Array<string>;
}

/**
 * Names for the dialogs and hold lines, read from the Library's agents and, for the task and lead
 * lines, the sessions given and every session above them.
 */
export const useControlNames = (sessionIds: ReadonlyArray<string> = []): ControlNames => {
  const agents = useAgents().data ?? [];
  const sessions = useSessionsByIds(sessionIds, { withAncestors: true }).data ?? [];
  const agentName = (agentId: number): string =>
    agents.find((agent) => agent.id === agentId)?.name ?? 'agent';
  return {
    agentName,
    agentLabel: (agentId) => `${agentName(agentId)} #${agentId}`,
    taskOf: (sessionId) =>
      sessions.find((session) => session.id === sessionId)?.title ?? 'Untitled session',
    leadLabelsAbove: (sessionId) => {
      const byId = new Map(sessions.map((session) => [session.id, session]));
      const labels: Array<string> = [];
      const seen = new Set<string>([sessionId]);
      let parentId = byId.get(sessionId)?.parentSessionId ?? null;
      while (parentId !== null && !seen.has(parentId)) {
        seen.add(parentId);
        const parent = byId.get(parentId);
        if (parent === undefined) break;
        if (parent.agentId !== null) labels.push(`${agentName(parent.agentId)} #${parent.agentId}`);
        parentId = parent.parentSessionId;
      }
      return labels;
    },
    leadLabelOf: (session) => {
      if (session.parentSessionId === null) return null;
      const lead = sessions.find((candidate) => candidate.id === session.parentSessionId);
      return lead?.agentId === undefined || lead.agentId === null
        ? 'its lead'
        : `${agentName(lead.agentId)} #${lead.agentId}`;
    },
  };
};
