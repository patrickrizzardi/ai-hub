import type { SelectOption } from '@/components/ui/Select';

import type { Agent, Project } from '../../library/api/types';

/*
 * What the start panel decides: where an agent may start, which project it starts on, and what
 * still stands in the way of Start. The project field's value is the select's own string, so a
 * choice that is not a project id (the "No project" option) is one option in `projectOptions` and
 * one case in `projectIdOf`.
 */

/** The select value of the "No project" option; no project id is written this way. */
export const NO_PROJECT = 'none';

/** What the project select stands for: nothing chosen yet (undefined), No project, or a project's id. */
export type ProjectChoice = number | typeof NO_PROJECT | undefined;

/** The projects `agent` may start in: the ones attached to it, with a workspace that is ready. */
export const projectsFor = (
  agent: Agent | undefined,
  projects: ReadonlyArray<Project>,
): ReadonlyArray<Project> =>
  agent === undefined
    ? []
    : projects.filter(({ id, status }) => status === 'ready' && agent.projectIds.includes(id));

/** The project select's options: No project first, then the projects in the order the library lists them. */
export const projectOptions = (available: ReadonlyArray<Project>): ReadonlyArray<SelectOption> => [
  { value: NO_PROJECT, label: 'No project · the agent picks per dispatch' },
  ...available.map(({ id, name }) => ({ value: String(id), label: name })),
];

/** What a select value stands for; undefined before anything is chosen. */
export const projectIdOf = (value: string): ProjectChoice => {
  if (value === '') {
    return undefined;
  }
  return value === NO_PROJECT ? NO_PROJECT : Number(value);
};

/**
 * Where the project starts when an agent is picked: No project for an agent with no project of
 * its own, its only project when it has exactly one, otherwise what the session opened last
 * worked in (a project of this agent, or No project), otherwise nothing.
 */
export const defaultProject = (
  available: ReadonlyArray<Project>,
  lastOpened: ProjectChoice,
): string => {
  const [only] = available;
  if (only === undefined) {
    return NO_PROJECT;
  }
  if (available.length === 1) {
    return String(only.id);
  }
  if (lastOpened === NO_PROJECT) {
    return NO_PROJECT;
  }
  const last = available.find(({ id }) => id === lastOpened);
  return last === undefined ? '' : String(last.id);
};

/** What Start still needs, the first thing missing in the order the panel asks for it; null when ready. */
export const missingForStart = (input: {
  readonly agent: Agent | undefined;
  readonly projectId: ProjectChoice;
  readonly text: string;
}): string | null => {
  if (input.agent === undefined) {
    return 'Pick an agent first.';
  }
  if (input.projectId === undefined) {
    return 'Pick the project the agent works in, or No project.';
  }
  return input.text.trim() === '' ? 'Write the first message.' : null;
};
