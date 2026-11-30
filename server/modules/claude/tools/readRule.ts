import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { failure, toolText } from './contract';
import { projectLines, projectTag, rolesLine } from './libraryText';
import type { HubOps, LibraryRuleEntry, LibraryRuleListEntry } from './contract';
import { escapePromptText } from '../../notes/promptText';

/*
 * read_rule: the caller's user's rules, read only. With no ruleId it lists every rule of the
 * user's with its trigger; with one it shows that rule whole: its text word for word, its trigger,
 * and the agents that get it, read by the resolver the Library pages use (sessions/hubLibrary.ts).
 * Granted by attaching it to the agent (shared/validation/Claude.ts attachedHubTools). Changes
 * nothing.
 */

export const READ_RULE_DESCRIPTION =
  "Read the rules in the owner's library. With no ruleId it lists every rule: its ruleId, name, one-line description, when it applies (always, on files matching globs, or when relevant) and the project it belongs to, if any. With a ruleId it shows that rule whole: its description, its trigger, its project if it has one (it then reaches every session in that project by itself and no other), its roles, its text word for word, and the agents that get it (for a project rule, the agents attached to its project). Use it to see what a rule tells an agent and whom it reaches. Read-only: it changes nothing; write_rule proposes changes and delete_rule a delete.";

const inputSchema = {
  ruleId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('A rule to show whole; leave out for the list of rules'),
};

const triggerText = (trigger: LibraryRuleListEntry['trigger']): string =>
  trigger.by === 'GLOB' ? `GLOB ${trigger.globs.join(', ')}` : trigger.by;

const listText = (rules: Array<LibraryRuleListEntry>): string =>
  rules.length === 0
    ? 'The owner has no rules.'
    : [
        'Rules:',
        ...rules.map(
          ({ name, id, description, trigger, project }) =>
            `- ${escapePromptText(name)} (ruleId ${id}): ${escapePromptText(description ?? '')} [${[
              triggerText(trigger),
              projectTag(project),
            ]
              .filter((part) => part !== '')
              .join(', ')}]`,
        ),
        '',
        'Call read_rule again with a ruleId to see one rule whole.',
      ].join('\n');

const ruleText = (rule: LibraryRuleEntry): string =>
  [
    `${escapePromptText(rule.name)} (ruleId ${rule.id})`,
    `Description: ${escapePromptText(rule.description ?? '')}`,
    `Trigger: ${triggerText(rule.trigger)}`,
    ...projectLines(rule.project),
    rolesLine(rule.roles),
    '',
    'Agents that get it:',
    ...(rule.agents.length === 0
      ? ['- none']
      : rule.agents.map(({ name, id }) => `- ${escapePromptText(name)} (agentId ${id})`)),
    '',
    'Content:',
    '',
    rule.content,
  ].join('\n');

export const readRuleTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool(
    'read_rule',
    READ_RULE_DESCRIPTION,
    inputSchema,
    async ({ ruleId }) => {
      try {
        return toolText(
          ruleId === undefined
            ? listText(await ops.libraryRules())
            : ruleText(await ops.libraryRule(ruleId)),
        );
      } catch (error) {
        return failure('Read refused', error);
      }
    },
    { annotations: { readOnlyHint: true } },
  );
