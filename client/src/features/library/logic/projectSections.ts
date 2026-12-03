import type { AgentGroupProject } from '@shared/validation/Agent';

import type { Project } from '../api/types';

/** The group an agent's projects come through, as the agent row names it. */
export interface ProjectGroup {
  readonly id: number;
  readonly name: string;
}

/**
 * How an agent's projects divide on its Projects tab. `via` holds the group's projects the agent
 * has no direct link to; `direct` every project linked directly (one the group also gives sits
 * here, because its box removes only the direct link); `rest` the others. The counts are over the
 * agent's links, never the filtered rows, and each project counts once in `linked`.
 */
export interface ProjectSections {
  readonly group: ProjectGroup | null;
  readonly via: ReadonlyArray<Project>;
  readonly direct: ReadonlyArray<Project>;
  readonly rest: ReadonlyArray<Project>;
  readonly counts: {
    readonly linked: number;
    readonly viaGroup: number;
    readonly direct: number;
    readonly both: number;
  };
}

/**
 * The ids of the projects an agent may use: its direct links and the group's, each once. The
 * server's `effectiveProjectIds` is the truth; every client read of "what reaches this agent"
 * goes through here. O(direct + group).
 */
export const effectiveProjectIds = (
  directIds: ReadonlyArray<number>,
  groupProjects: ReadonlyArray<AgentGroupProject>,
): ReadonlyArray<number> => [
  ...new Set([...directIds, ...groupProjects.map((entry) => entry.projectId)]),
];

/**
 * How many projects an agent may use, each once. The tab's count, its Linked chip and its summary
 * all read this, so the three never disagree.
 */
export const effectiveProjectCount = (
  directIds: ReadonlyArray<number>,
  groupProjects: ReadonlyArray<AgentGroupProject>,
): number => effectiveProjectIds(directIds, groupProjects).length;

/**
 * Splits `shown` into the tab's sections, and counts what the agent may use. An agent
 * sits in one group, so the group is the first entry's. O(projects).
 */
export const projectSections = (
  shown: ReadonlyArray<Project>,
  directIds: ReadonlyArray<number>,
  groupProjects: ReadonlyArray<AgentGroupProject>,
): ProjectSections => {
  const [first] = groupProjects;
  const viaIds = new Set(groupProjects.map((entry) => entry.projectId));
  const isDirect = (project: Project): boolean => directIds.includes(project.id);
  const inGroup = (project: Project): boolean => viaIds.has(project.id);
  return {
    group: first === undefined ? null : { id: first.groupId, name: first.groupName },
    via: shown.filter((project) => inGroup(project) && !isDirect(project)),
    direct: shown.filter(isDirect),
    rest: shown.filter((project) => !isDirect(project) && !inGroup(project)),
    counts: {
      linked: effectiveProjectCount(directIds, groupProjects),
      viaGroup: viaIds.size,
      direct: directIds.length,
      both: directIds.filter((id) => viaIds.has(id)).length,
    },
  };
};
