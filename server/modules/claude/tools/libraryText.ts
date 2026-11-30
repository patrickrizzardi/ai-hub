import type { LibraryRef } from './contract';
import { escapePromptText } from '../../notes/promptText';

/*
 * The lines the library read tools (read_agent, read_rule, read_runbook) share.
 */

// The roles an agent holds or an item carries, as the read tools show them.
export const rolesLine = (roles: Array<LibraryRef>): string =>
  `Roles: ${roles.length === 0 ? 'none' : roles.map(({ name, id }) => `${escapePromptText(name)} (roleId ${id})`).join(', ')}`;

// The line a project rule or runbook is shown with whole (read_rule, read_runbook); a global item
// has none.
export const projectLines = (project: LibraryRef | null): Array<string> =>
  project === null
    ? []
    : [
        `Project: ${escapePromptText(project.name)} (projectId ${project.id}); it reaches every session in that project by itself and no other`,
      ];

// What a list row adds for a project rule or runbook; nothing for a global item.
export const projectTag = (project: LibraryRef | null): string =>
  project === null ? '' : `project ${escapePromptText(project.name)} (projectId ${project.id})`;
