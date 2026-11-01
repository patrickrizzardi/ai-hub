import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { claudeEffort, claudeModel } from '../../../../shared/validation/Claude';
import { triggerBy } from '../../../../shared/validation/Rule';
import type { LibraryChangeProposal } from '../../../../shared/validation/LibraryChange';
import { failure, toolText } from './contract';
import type { HubOps, ToolText } from './contract';

/*
 * write_agent, write_rule and write_runbook: propose a new agent, rule or runbook of the caller's
 * user's, or a change to one. None of them changes the library. Each call records a change request
 * for the owner (sessions/hubLibraryWrite.ts, library/changes.ts) and returns at once with its
 * number; the owner approves or rejects it from the Inbox, the hub applies an approved one, and the
 * proposing session is sent a hub message with the decision (sessions/changeDecisions.ts). A field
 * left out keeps the item's value; a list given replaces the whole list. A second proposal for the
 * same item replaces the agent's earlier pending one, and the reply names it. The proposal is checked
 * as the item's own save checks it, so a refusal comes back as this call's error and the owner never
 * sees it. Granted by attaching each to the agent (shared/validation/Claude.ts attachedHubTools).
 */

const APPROVAL =
  'Nothing changes when you call it: the change is submitted to the owner, who approves or rejects it, and only an approved change is applied. The call returns at once, saying "Submitted as change N for the owner\'s approval", and you will get a message with the decision later, so carry on with your work meanwhile. A field you leave out keeps its current value (for a new item, its default); a list you give replaces the whole list. Proposing again for the same item (for a new one, the same name) while your earlier change to it still waits replaces that earlier change: the owner has one inbox item for it, your newest version, compared with the item as it is now, so give every field you want changed again. Only a change that still waits is replaced. One the owner already approved or rejected is never touched, and proposing again then makes a new inbox item. If the owner asks whether you updated it, the reply you got says which happened.';

export const WRITE_AGENT_DESCRIPTION = `Propose a new agent for the owner's library, or a change to one (give its agentId; read_agent shows the agents and their ids). ${APPROVAL} A new agent needs name, definition, defaultModel and defaultEffort.`;

export const WRITE_RULE_DESCRIPTION = `Propose a new rule for the owner's library, or a change to one (give its ruleId; read_rule shows the rules and their ids). ${APPROVAL} A new rule needs name, description, content and trigger; a GLOB trigger needs globs.`;

export const WRITE_RUNBOOK_DESCRIPTION = `Propose a new runbook for the owner's library, or a change to one (give its runbookId; read_runbook shows the runbooks and their ids). ${APPROVAL} A new runbook needs name, description and content.`;

const targetId = (what: string): z.ZodOptional<z.ZodNumber> =>
  z
    .number()
    .int()
    .positive()
    .optional()
    .describe(`The ${what} to change; leave out to propose a new ${what}`);

const reason = z
  .string()
  .min(1)
  .describe('Why you propose this change; the owner reads it beside the change');

const ids = (what: string): z.ZodOptional<z.ZodArray<z.ZodNumber>> =>
  z
    .array(z.number().int().positive())
    .optional()
    .describe(`Every ${what} id the agent has after the change; replaces the list`);

const agentInput = {
  agentId: targetId('agent'),
  reason,
  name: z.string().optional(),
  description: z
    .string()
    .nullable()
    .optional()
    .describe('One line saying what the agent is for; null clears it'),
  definition: z.string().optional().describe("The agent's own system prompt, whole"),
  defaultModel: z.enum(claudeModel).optional(),
  defaultEffort: z.enum(claudeEffort).optional(),
  tools: z
    .array(z.string())
    .optional()
    .describe('Every tool the agent has after the change, built-in and hub tools by name'),
  roleIds: ids('role'),
  ruleIds: ids('rule attached by hand'),
  runbookIds: ids('runbook attached by hand'),
  projectIds: ids('project it may be started in'),
  excludedRuleIds: ids('rule it excludes although a role brings it in'),
  excludedRunbookIds: ids('runbook it excludes although a role brings it in'),
};

const ruleInput = {
  ruleId: targetId('rule'),
  reason,
  name: z.string().optional(),
  description: z
    .string()
    .optional()
    .describe('One line; for a RELEVANCE rule it says when the rule applies'),
  trigger: z
    .enum(Object.values(triggerBy))
    .optional()
    .describe(
      'When the rule reaches an agent: ALWAYS, on files matching globs (GLOB), or RELEVANCE',
    ),
  globs: z.array(z.string()).optional().describe("A GLOB rule's file patterns; replaces the list"),
  content: z.string().optional().describe("The rule's text, whole"),
};

const runbookInput = {
  runbookId: targetId('runbook'),
  reason,
  name: z.string().optional(),
  description: z.string().optional().describe('One line saying what the runbook is for'),
  content: z.string().optional().describe("The runbook's text, whole"),
};

const submit = async (ops: HubOps, proposal: LibraryChangeProposal): Promise<ToolText> => {
  try {
    const { changeId, replacedChangeId } = await ops.proposeLibraryChange(proposal);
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

export const writeAgentTool = (ops: HubOps): ReturnType<typeof tool<typeof agentInput>> =>
  tool(
    'write_agent',
    WRITE_AGENT_DESCRIPTION,
    agentInput,
    async ({ agentId, reason: why, ...fields }) =>
      submit(ops, { kind: 'agent', targetId: agentId ?? null, reason: why, fields }),
  );

export const writeRuleTool = (ops: HubOps): ReturnType<typeof tool<typeof ruleInput>> =>
  tool(
    'write_rule',
    WRITE_RULE_DESCRIPTION,
    ruleInput,
    async ({ ruleId, reason: why, ...fields }) =>
      submit(ops, { kind: 'rule', targetId: ruleId ?? null, reason: why, fields }),
  );

export const writeRunbookTool = (ops: HubOps): ReturnType<typeof tool<typeof runbookInput>> =>
  tool(
    'write_runbook',
    WRITE_RUNBOOK_DESCRIPTION,
    runbookInput,
    async ({ runbookId, reason: why, ...fields }) =>
      submit(ops, { kind: 'runbook', targetId: runbookId ?? null, reason: why, fields }),
  );
