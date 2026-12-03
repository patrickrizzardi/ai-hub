import type { OrgGroup, OrgSeat } from '../org/api/types';

/** The least an agent needs for the attach list: who it is and the model it defaults to. */
export interface AttachAgent {
  readonly id: number;
  readonly name: string;
  readonly defaultModel: string;
}

/** One org group in the attach list, with the agents whose seat is in it. */
export interface AttachGroup {
  readonly id: number;
  readonly name: string;
  readonly agents: ReadonlyArray<AttachAgent>;
}

export interface AttachSections {
  /** The chart's groups, in the chart's order. */
  readonly groups: ReadonlyArray<AttachGroup>;
  /** The agents in no group, or with no seat on the chart. */
  readonly loose: ReadonlyArray<AttachAgent>;
}

/**
 * Splits the agents into the chart's groups and the rest. An agent's group is the one its seat is
 * in; an agent with no seat, or a seat in no group, is loose. O(agents + seats + groups).
 */
export const attachSections = (
  agents: ReadonlyArray<AttachAgent>,
  groups: ReadonlyArray<OrgGroup>,
  seats: ReadonlyArray<OrgSeat>,
): AttachSections => {
  const groupOfAgent = new Map(
    seats.flatMap((seat) => (seat.groupId === null ? [] : [[seat.agentId, seat.groupId] as const])),
  );
  const known = new Set(groups.map((group) => group.id));
  const inGroup = (agent: AttachAgent, groupId: number): boolean =>
    groupOfAgent.get(agent.id) === groupId;
  return {
    groups: groups.map((group) => ({
      id: group.id,
      name: group.name,
      agents: agents.filter((agent) => inGroup(agent, group.id)),
    })),
    loose: agents.filter((agent) => !known.has(groupOfAgent.get(agent.id) ?? -1)),
  };
};

/** The agents that get the new project: the members of every linked group, and those ticked directly. */
export const agentsGettingProject = (
  sections: AttachSections,
  linkedGroupIds: ReadonlyArray<number>,
  directAgentIds: ReadonlyArray<number>,
): ReadonlySet<number> => {
  const getting = new Set<number>(directAgentIds);
  for (const group of sections.groups) {
    if (linkedGroupIds.includes(group.id)) {
      for (const agent of group.agents) {
        getting.add(agent.id);
      }
    }
  }
  return getting;
};

/**
 * What the line under the attach list says: the groups linked, how many agents are ticked directly,
 * and how many agents get the project in all, each counted once however it came.
 */
export const attachSummary = (
  sections: AttachSections,
  directAgentIds: ReadonlyArray<number>,
  linkedGroupIds: ReadonlyArray<number>,
): {
  readonly linkedNames: ReadonlyArray<string>;
  readonly direct: number;
  readonly gets: number;
} => ({
  linkedNames: sections.groups
    .filter((group) => linkedGroupIds.includes(group.id))
    .map((group) => group.name),
  direct: directAgentIds.length,
  gets: agentsGettingProject(sections, linkedGroupIds, directAgentIds).size,
});
