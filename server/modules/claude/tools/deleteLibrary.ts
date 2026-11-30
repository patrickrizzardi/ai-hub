import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { LibraryDeletableKind } from '../../../../shared/validation/LibraryChange';
import { failure, toolText } from './contract';
import type { HubOps, ToolText } from './contract';

/*
 * delete_agent, delete_rule, delete_runbook and delete_role: propose deleting one of the caller's
 * user's agents, rules, runbooks or roles. None of them deletes anything. Each call records a delete
 * request for the owner (sessions/hubLibraryWrite.ts, library/changes.ts proposeDelete) and returns
 * at once with its number; the owner sees what the delete takes away in the Inbox before approving,
 * the hub deletes the item through its own delete on approval, and the proposing session is sent a
 * hub message with the decision (sessions/changeDecisions.ts). Separate from the write tools, so the
 * owner can let an agent edit the library without letting it propose deletes. Granted by attaching
 * each to the agent (shared/validation/Claude.ts attachedHubTools).
 */

const APPROVAL =
  'Nothing is deleted now: the call files the delete for the owner, who sees what it takes away, and returns at once ("Submitted as change N for the owner\'s approval"); the decision reaches you later as a hub message. An approved delete is permanent. Proposing again to delete the same item while your delete still waits replaces it; a waiting change to the item stays a separate request. Refused at once for an id that is not the owner\'s, or with 25 of your changes already waiting. If the item changes or goes before the owner decides, the delete can only be rejected. To see or withdraw a delete while it waits, use list_library_changes, read_library_change and withdraw_library_change.';

export const DELETE_AGENT_DESCRIPTION = `Propose deleting one of the owner's agents (give its agentId; read_agent shows the agents and their ids). ${APPROVAL} The agent's roles, attachments and exclusions go with it; the rules and runbooks it got stay in the library, and the sessions it ran keep their history. A session of it still running is not stopped.`;

export const DELETE_RULE_DESCRIPTION = `Propose deleting one of the owner's rules (give its ruleId; read_rule shows the rules, their ids and the agents that get them). ${APPROVAL} Every agent that gets the rule, by a role or by hand, loses it, and a running session of it is told so with the next message it is sent.`;

export const DELETE_RUNBOOK_DESCRIPTION = `Propose deleting one of the owner's runbooks (give its runbookId; read_runbook shows the runbooks, their ids and the agents that get them). ${APPROVAL} Every agent that gets the runbook, by a role or by hand, loses it, and a running session of it is told so with the next message it is sent.`;

export const DELETE_ROLE_DESCRIPTION = `Propose deleting one of the owner's roles (give its roleId; read_role shows the roles, who holds each and what it carries). ${APPROVAL} The role leaves every agent, rule and runbook that has it: an agent loses each rule and runbook it got only through that role, and keeps what it has by hand or through another role. The agents, rules and runbooks themselves stay.`;

const reason = z
  .string()
  .min(1)
  .describe('Why the item should go, up to 2000 characters; the owner reads it beside the delete');

const idOf = (what: string): z.ZodNumber =>
  z.number().int().positive().describe(`The ${what} to delete`);

const agentInput = { agentId: idOf('agent'), reason };
const ruleInput = { ruleId: idOf('rule'), reason };
const runbookInput = { runbookId: idOf('runbook'), reason };
const roleInput = { roleId: idOf('role'), reason };

const submit = async (
  ops: HubOps,
  kind: LibraryDeletableKind,
  targetId: number,
  why: string,
): Promise<ToolText> => {
  try {
    const { changeId, replacedChangeId } = await ops.proposeLibraryDelete({
      kind,
      targetId,
      reason: why,
    });
    const outcome =
      replacedChangeId === null
        ? 'It is a new inbox item.'
        : `It replaced your earlier change ${replacedChangeId}, which was still waiting, so the owner has one inbox item for this and it is your newest version.`;
    return toolText(
      `Submitted as change ${changeId} for the owner's approval. ${outcome} You will get a message with the decision.`,
    );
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
