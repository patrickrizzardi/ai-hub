import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { boardScopes, watchKinds } from '../../../../shared/validation/Board';
import { claudeEffort, claudeModel } from '../../../../shared/validation/Claude';
import { triggerBy } from '../../../../shared/validation/Rule';
import type { LibraryChangeProposal } from '../../../../shared/validation/LibraryChange';
import { failure, toolText } from './contract';
import type { HubOps, ToolText } from './contract';

/*
 * write_agent, write_rule, write_runbook and write_role: propose a new agent, rule, runbook or role
 * of the caller's user's, or a change to one (for a role, a new name: a role has nothing else; the
 * delete tools are deleteLibrary.ts). write_project proposes one thing only, a new one-line
 * description for an existing project: no new project, no new name, nothing about where it lives
 * or what account it runs on, since those decide what code an agent runs and stay the owner's.
 * None of them changes the library. Each call records a change request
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

// How roles work (library/agentLibrary.ts), told to every write tool before it proposes one.
const ROLE_MEANING =
  'Roles: a role groups agents, rules and runbooks that belong together, and an agent gets every rule and runbook that shares a role with it, automatically. So a rule or runbook put on a broad role reaches every agent holding that role, and an agent put on a broad role gets everything that role carries.';

// What to check before putting something on a role, for the tools that do.
const ROLES = `${ROLE_MEANING} Use roles only to group things that belong together, and keep them narrow, with strict boundaries. Before you attach anything to a role, check with read_role who holds it and what it carries. A rule or runbook with no role belongs to no agent until it is given a role or attached to an agent directly (that agent's ruleIds or runbookIds).`;

// What to do when one agent must not get what a broad role would hand it.
const EXCLUDE =
  'If an agent must not get a rule or runbook it would receive through a role it holds, propose the exclusion on that agent with write_agent: excludedRuleIds or excludedRunbookIds, each of which replaces the whole list, so send the full list.';

export const WRITE_AGENT_DESCRIPTION = `Propose a new agent for the owner's library, or a change to one (give its agentId; read_agent shows the agents and their ids). ${APPROVAL} A new agent needs name, definition, defaultModel and defaultEffort. defaultWatch (task or plan) and boardScope (reach or all) set its task board defaults; like everything else they apply only when the owner approves. ${ROLES} ${EXCLUDE}`;

export const WRITE_RULE_DESCRIPTION = `Propose a new rule for the owner's library, or a change to one (give its ruleId; read_rule shows the rules and their ids). ${APPROVAL} A new rule needs name, description, content and trigger; a GLOB trigger needs globs. ${ROLES} ${EXCLUDE}`;

export const WRITE_ROLE_DESCRIPTION = `Propose a new role for the owner's library, or a new name for one (give its roleId; read_role shows the roles and their ids). ${APPROVAL} ${ROLE_MEANING} A role has only a name: who holds it and what it carries are set from the other side, with roleIds on write_agent, write_rule and write_runbook. A new role needs a name. Roles are narrow groups with strict boundaries; check read_role first so you don't duplicate one (two names that differ only in case are one role). A role you propose has no id until the owner approves it; the approval message tells you its id, then use it in roleIds on write_agent, write_rule or write_runbook. To delete a role, use delete_role.`;

export const WRITE_RUNBOOK_DESCRIPTION = `Propose a new runbook for the owner's library, or a change to one (give its runbookId; read_runbook shows the runbooks and their ids). ${APPROVAL} A new runbook needs name, description and content. ${ROLES} ${EXCLUDE}`;

export const WRITE_PROJECT_DESCRIPTION = `Propose a new one-line description for one of the owner's projects (give its projectId; list_projects shows the projects, their ids and their descriptions now). It changes the description and nothing else: it cannot create, rename or delete a project, or change where it lives or the account it runs on. An empty description clears it. Nothing changes when you call it: the change is submitted to the owner, who approves or rejects it, and only an approved change is applied. The call returns at once, saying "Submitted as change N for the owner's approval", and you will get a message with the decision later, so carry on with your work meanwhile. Proposing again for the same project while your earlier change to it still waits replaces that earlier change, so the owner has one inbox item for it, your newest version.`;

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

// A rule's or runbook's roles: every agent holding one of them gets the item.
const itemRoles = (what: string): z.ZodOptional<z.ZodArray<z.ZodNumber>> =>
  z
    .array(z.number().int().positive())
    .optional()
    .describe(
      `Every id of the owner's roles the ${what} has after the change; replaces the list. Every agent holding one of them gets the ${what}, so use narrow roles only, checked first with read_role. Left out of a new ${what}, it has no role and reaches no agent until it is given one or attached to an agent directly`,
    );

// An agent's roles: it gets every rule and runbook they carry.
const agentRoles = z
  .array(z.number().int().positive())
  .optional()
  .describe(
    "Every id of the owner's roles the agent holds after the change; replaces the list. The agent gets every rule and runbook those roles carry, so use narrow roles only, checked first with read_role, and exclude what it must not get with excludedRuleIds or excludedRunbookIds",
  );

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
  roleIds: agentRoles,
  ruleIds: ids('rule attached by hand'),
  runbookIds: ids('runbook attached by hand'),
  projectIds: ids('project it may be started in (list_projects shows the projects and their ids)'),
  excludedRuleIds: ids('rule it must not get although one of its roles brings it in'),
  excludedRunbookIds: ids('runbook it must not get although one of its roles brings it in'),
  defaultWatch: z
    .enum(watchKinds)
    .optional()
    .describe(
      'What a dispatcher agent watches by default: the card it dispatches or its whole plan',
    ),
  boardScope: z
    .enum(boardScopes)
    .optional()
    .describe('Which cards the agent sees on the task board: those in its reach, or all'),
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
  roleIds: itemRoles('rule'),
};

const runbookInput = {
  runbookId: targetId('runbook'),
  reason,
  name: z.string().optional(),
  description: z.string().optional().describe('One line saying what the runbook is for'),
  content: z.string().optional().describe("The runbook's text, whole"),
  roleIds: itemRoles('runbook'),
};

const roleInput = {
  roleId: targetId('role'),
  reason,
  name: z.string().optional().describe("The role's name; for a new role, required"),
};

const projectInput = {
  projectId: z.number().int().positive().describe('The project whose description to change'),
  reason,
  description: z
    .string()
    .describe("The project's new description: one line, at most 255 characters; empty clears it"),
};

// Files the proposal and answers with its number, or the refusal; write_org's too (writeOrg.ts).
export const submitChange = async (
  ops: HubOps,
  proposal: LibraryChangeProposal,
): Promise<ToolText> => {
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
      submitChange(ops, { kind: 'agent', targetId: agentId ?? null, reason: why, fields }),
  );

export const writeRuleTool = (ops: HubOps): ReturnType<typeof tool<typeof ruleInput>> =>
  tool(
    'write_rule',
    WRITE_RULE_DESCRIPTION,
    ruleInput,
    async ({ ruleId, reason: why, ...fields }) =>
      submitChange(ops, { kind: 'rule', targetId: ruleId ?? null, reason: why, fields }),
  );

export const writeRunbookTool = (ops: HubOps): ReturnType<typeof tool<typeof runbookInput>> =>
  tool(
    'write_runbook',
    WRITE_RUNBOOK_DESCRIPTION,
    runbookInput,
    async ({ runbookId, reason: why, ...fields }) =>
      submitChange(ops, { kind: 'runbook', targetId: runbookId ?? null, reason: why, fields }),
  );

export const writeRoleTool = (ops: HubOps): ReturnType<typeof tool<typeof roleInput>> =>
  tool(
    'write_role',
    WRITE_ROLE_DESCRIPTION,
    roleInput,
    async ({ roleId, reason: why, ...fields }) =>
      submitChange(ops, { kind: 'role', targetId: roleId ?? null, reason: why, fields }),
  );

export const writeProjectTool = (ops: HubOps): ReturnType<typeof tool<typeof projectInput>> =>
  tool(
    'write_project',
    WRITE_PROJECT_DESCRIPTION,
    projectInput,
    async ({ projectId, reason: why, description }) =>
      submitChange(ops, {
        kind: 'project',
        targetId: projectId,
        reason: why,
        fields: { description },
      }),
  );
