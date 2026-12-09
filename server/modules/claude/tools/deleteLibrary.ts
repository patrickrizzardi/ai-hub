import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  NOTE_MAX_LENGTH,
  type LibraryDeletableKind,
} from '../../../../shared/validation/LibraryChange';
import { failure, toolText } from './contract';
import type { HubOps, ToolText } from './contract';
import { submittedText } from './writeLibrary';

export const DELETE_AGENT_DESCRIPTION =
  "Deletes one of the owner's agents. It removes its roles, attachments and exclusions; the rules and runbooks it got stay in the library, and the sessions it ran keep their history. A session of it still running is not stopped.";

export const DELETE_RULE_DESCRIPTION =
  "Deletes one of the owner's rules, taking it from every agent that gets it, by a role or by hand.";

export const DELETE_RUNBOOK_DESCRIPTION =
  "Deletes one of the owner's runbooks, taking it from every agent that gets it, by a role or by hand.";

export const DELETE_ROLE_DESCRIPTION =
  "Deletes one of the owner's roles, taking it off every agent, rule and runbook that has it: an agent loses each rule and runbook it got only through that role, and keeps what it has by hand or through another role. The agents, rules and runbooks themselves stay.";

const reason = z
  .string()
  .min(1)
  .max(NOTE_MAX_LENGTH)
  .describe('Why the item should go; the owner reads it beside the delete');

const idOf = (what: string, lister: string): z.ZodNumber =>
  z.number().int().positive().describe(`The ${what} to delete (${lister})`);

const agentInput = { agentId: idOf('agent', 'read_agent lists them'), reason };
const ruleInput = {
  ruleId: idOf('rule', 'read_rule lists them with the agents that get them'),
  reason,
};
const runbookInput = {
  runbookId: idOf('runbook', 'read_runbook lists them with the agents that get them'),
  reason,
};
const roleInput = {
  roleId: idOf('role', 'read_role lists them with who holds each and what it carries'),
  reason,
};

const submit = async (
  ops: HubOps,
  kind: LibraryDeletableKind,
  targetId: number,
  why: string,
): Promise<ToolText> => {
  try {
    const outcome = await ops.proposeLibraryDelete({ kind, targetId, reason: why });
    return toolText(submittedText(outcome));
  } catch (error) {
    return failure('Proposal refused', error);
  }
};

export const deleteAgentTool = (ops: HubOps): ReturnType<typeof tool<typeof agentInput>> =>
  tool('delete_agent', DELETE_AGENT_DESCRIPTION, agentInput, async ({ agentId, reason: why }) =>
    submit(ops, 'agent', agentId, why),
  );

export const deleteRuleTool = (ops: HubOps): ReturnType<typeof tool<typeof ruleInput>> =>
  tool('delete_rule', DELETE_RULE_DESCRIPTION, ruleInput, async ({ ruleId, reason: why }) =>
    submit(ops, 'rule', ruleId, why),
  );

export const deleteRunbookTool = (ops: HubOps): ReturnType<typeof tool<typeof runbookInput>> =>
  tool(
    'delete_runbook',
    DELETE_RUNBOOK_DESCRIPTION,
    runbookInput,
    async ({ runbookId, reason: why }) => submit(ops, 'runbook', runbookId, why),
  );

export const deleteRoleTool = (ops: HubOps): ReturnType<typeof tool<typeof roleInput>> =>
  tool('delete_role', DELETE_ROLE_DESCRIPTION, roleInput, async ({ roleId, reason: why }) =>
    submit(ops, 'role', roleId, why),
  );
