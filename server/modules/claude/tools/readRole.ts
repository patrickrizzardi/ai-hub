import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { failure, toolText } from './contract';
import type { HubOps, LibraryRef, LibraryRoleEntry, LibraryRoleListEntry } from './contract';
import { escapePromptText } from '../../notes/promptText';

/*
 * read_role: the caller's user's roles, read only. With no roleId it lists every role with how many
 * agents hold it and how many rules and runbooks it carries; with one it names them, read through
 * the library's own role data (sessions/hubLibrary.ts). An agent proposing to put an agent, a rule
 * or a runbook on a role (write_agent, write_rule, write_runbook) reads it here first. Granted by
 * attaching it to the agent (shared/validation/Claude.ts attachedHubTools). Changes nothing; a new
 * role or a new name for one is proposed with write_role (writeLibrary.ts), and deleting one with
 * delete_role (deleteLibrary.ts).
 */

export const READ_ROLE_DESCRIPTION =
  "Read the roles in the owner's library. A role groups agents, rules and runbooks that belong together: every agent holding a role gets every rule and runbook the role carries, automatically, unless that agent excludes one. With no roleId it lists every role: its roleId, its name, how many agents hold it and how many rules and runbooks it carries. With a roleId it names the agents that hold it and the rules and runbooks it carries. Check a role here before you propose putting an agent, a rule or a runbook on it, so you know who it would reach. Read-only: it changes nothing; write_role proposes a new role or name and delete_role a delete.";

const inputSchema = {
  roleId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('A role to show whole; leave out for the list of roles'),
};

const counted = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

const listText = (roles: Array<LibraryRoleListEntry>): string =>
  roles.length === 0
    ? 'The owner has no roles.'
    : [
        'Roles:',
        ...roles.map(
          ({ name, id, agents, rules, runbooks }) =>
            `- ${escapePromptText(name)} (roleId ${id}): ${counted(agents, 'agent')}, ${counted(rules, 'rule')}, ${counted(runbooks, 'runbook')}`,
        ),
        '',
        'Call read_role again with a roleId to see who holds one role and what it carries.',
      ].join('\n');

const refsText = (items: Array<LibraryRef>, idName: string): Array<string> =>
  items.length === 0
    ? ['- none']
    : items.map(({ name, id }) => `- ${escapePromptText(name)} (${idName} ${id})`);

const roleText = (role: LibraryRoleEntry): string =>
  [
    `${escapePromptText(role.name)} (roleId ${role.id})`,
    '',
    'Agents that hold it:',
    ...refsText(role.agents, 'agentId'),
    '',
    'Rules it carries:',
    ...refsText(role.rules, 'ruleId'),
    '',
    'Runbooks it carries:',
    ...refsText(role.runbooks, 'runbookId'),
  ].join('\n');

export const readRoleTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool(
    'read_role',
    READ_ROLE_DESCRIPTION,
    inputSchema,
    async ({ roleId }) => {
      try {
        return toolText(
          roleId === undefined
            ? listText(await ops.libraryRoles())
            : roleText(await ops.libraryRole(roleId)),
        );
      } catch (error) {
        return failure('Read refused', error);
      }
    },
    { annotations: { readOnlyHint: true } },
  );
