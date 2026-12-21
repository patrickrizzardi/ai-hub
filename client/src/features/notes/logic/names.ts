import type { Agent, Project, Role } from '../../library/api/types';

/** Looks ids up in the library lists the Notes page already holds; an id not in them reads as itself. */
export interface Names {
  readonly agent: (id: number) => string;
  readonly project: (id: number) => string;
  readonly role: (id: number) => string;
  /** How a note is shared, as a line: "Private", "Role · frontend", "Every agent". */
  readonly sharing: (note: {
    readonly share: 'none' | 'role' | 'all';
    readonly roleIds: ReadonlyArray<number>;
  }) => string;
  /** Where a note applies: "Global", or the names of its projects, comma separated. */
  readonly where: (projectIds: ReadonlyArray<number>) => string;
}

export const makeNames = (
  agents: ReadonlyArray<Agent> | undefined,
  projects: ReadonlyArray<Project> | undefined,
  roles: ReadonlyArray<Role> | undefined,
): Names => {
  const agent = (id: number): string => agents?.find((one) => one.id === id)?.name ?? `agent ${id}`;
  const project = (id: number): string =>
    projects?.find((one) => one.id === id)?.name ?? `project ${id}`;
  const role = (id: number): string => roles?.find((one) => one.id === id)?.name ?? `role ${id}`;
  return {
    agent,
    project,
    role,
    sharing: (note) => {
      if (note.share === 'none') {
        return 'Private';
      }
      return note.share === 'all' ? 'Every agent' : `Role · ${note.roleIds.map(role).join(', ')}`;
    },
    where: (projectIds) =>
      projectIds.length === 0 ? 'Global' : projectIds.map(project).join(', '),
  };
};
