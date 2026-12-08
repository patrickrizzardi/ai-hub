import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { LibraryDeletableKind } from '../../../../shared/validation/LibraryChange';
import { failure, toolText } from './contract';
import type { HubOps, ToolText } from './contract';
import { submittedText } from './writeLibrary';

/*
 * delete_agent, delete_rule, delete_runbook and delete_role: propose deleting one of the caller's
 * user's agents, rules, runbooks or roles. None of them deletes anything. Each call records a delete
 * request for the owner (sessions/hubLibraryWrite.ts, library/changes.ts proposeDelete) and returns
 * at once with its number; the owner sees what the delete takes away in the Inbox before approving,
 * the hub deletes the item through its own delete on approval, and the proposing session is sent a
 * hub message with the decision (sessions/changeDecisions.ts). The text they share is
 * toolGroups/libraryBlock.ts's. Separate from the write tools, so the
 * owner can let an agent edit the library without letting it propose deletes. Granted by attaching
 * each to the agent (shared/validation/Claude.ts attachedHubTools).
 */

export const DELETE_AGENT_DESCRIPTION =
  "Propose deleting one of the owner's agents. The agent's roles, attachments and exclusions go with it; the rules and runbooks it got stay in the library, and the sessions it ran keep their history. A session of it still running is not stopped.";

export const DELETE_RULE_DESCRIPTION =
  "Propose deleting one of the owner's rules. Every agent that gets the rule, by a role or by hand, loses it, and a running session of it is told so with the next message it is sent.";

export const DELETE_RUNBOOK_DESCRIPTION =
  "Propose deleting one of the owner's runbooks. Every agent that gets the runbook, by a role or by hand, loses it, and a running session of it is told so with the next message it is sent.";

export const DELETE_ROLE_DESCRIPTION =
  "Propose deleting one of the owner's roles. The role leaves every agent, rule and runbook that has it: an agent loses each rule and runbook it got only through that role, and keeps what it has by hand or through another role. The agents, rules and runbooks themselves stay.";

const reason = z
  .string()
  .min(1)
  .describe('Why the item should go, up to 2000 characters; the owner reads it beside the delete');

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
