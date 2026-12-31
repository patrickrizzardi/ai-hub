import type { Project } from '../library/api/types';

export const pinnedProjects = (projects: ReadonlyArray<Project>): Array<Project> =>
  projects
    .filter((project) => typeof project.pinPosition === 'number')
    .sort((left, right) => (left.pinPosition ?? 0) - (right.pinPosition ?? 0));

export const pinnedIds = (projects: ReadonlyArray<Project>): Array<number> =>
  pinnedProjects(projects).map((project) => project.id);

export const movedTo = (ids: ReadonlyArray<number>, id: number, target: number): Array<number> => {
  const from = ids.indexOf(id);
  if (from < 0) {
    return [...ids];
  }
  const rest = ids.filter((pinned) => pinned !== id);
  const to = Math.max(0, Math.min(rest.length, target));
  return [...rest.slice(0, to), id, ...rest.slice(to)];
};

export const withPinOrder = (
  projects: ReadonlyArray<Project>,
  ids: ReadonlyArray<number>,
): Array<Project> =>
  projects.map((project) => {
    const position = ids.indexOf(project.id);
    return { ...project, pinPosition: position < 0 ? null : position };
  });
