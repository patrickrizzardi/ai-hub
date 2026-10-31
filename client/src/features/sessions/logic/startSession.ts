import type { SelectOption } from '@/components/ui/Select';

import type { Agent, Project } from '../../library/api/types';

/*
 * What the start panel decides: where an agent may start, which project it starts on, and what
 * still stands in the way of Start. The project field's value is the select's own string, so a
 * choice that is not a project id (the "No project" option, once the hub accepts it) is one more
 * option here and one more case in `projectIdOf`.
 */

/** The projects `agent` may start in: the ones attached to it, with a workspace that is ready. */
export const projectsFor = (
  agent: Agent | undefined,
  projects: ReadonlyArray<Project>,
): ReadonlyArray<Project> =>
  agent === undefined
    ? []
    : projects.filter(({ id, status }) => status === 'ready' && agent.projectIds.includes(id));

/** The project select's options, in the order the library lists them. */
export const projectOptions = (available: ReadonlyArray<Project>): ReadonlyArray<SelectOption> =>
  available.map(({ id, name }) => ({ value: String(id), label: name }));

/** The project id a select value stands for; null before anything is chosen. */
export const projectIdOf = (value: string): number | null => (value === '' ? null : Number(value));

/**
 * Where the project starts when an agent is picked: its only project when it has exactly one,
 * otherwise the project of the session opened last when the agent works there, otherwise nothing.
 */
export const defaultProject = (
  available: ReadonlyArray<Project>,
  lastOpenedProjectId: number | null,
): string => {
  const [only] = available;
  if (available.length === 1 && only !== undefined) {
    return String(only.id);
  }
  const last = available.find(({ id }) => id === lastOpenedProjectId);
  return last === undefined ? '' : String(last.id);
};

/** What Start still needs, the first thing missing in the order the panel asks for it; null when ready. */
export const missingForStart = (input: {
  readonly agent: Agent | undefined;
  readonly projectId: number | null;
  readonly projectCount: number;
  readonly text: string;
}): string | null => {
  if (input.agent === undefined) {
    return 'Pick an agent first.';
  }
  if (input.projectId === null) {
    return input.projectCount === 0
      ? `${input.agent.name} has no project it can start in. Attach one on the agent in the Library.`
      : 'Pick the project the agent works in.';
  }
  return input.text.trim() === '' ? 'Write the first message.' : null;
};
