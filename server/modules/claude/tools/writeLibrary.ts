import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { boardScopes, watchKinds } from '../../../../shared/validation/Board';
import { claudeEffort, claudeModel } from '../../../../shared/validation/Claude';
import { triggerBy } from '../../../../shared/validation/Rule';
import type { LibraryToolProposal } from '../../../../shared/validation/LibraryChange';
import { failure, toolText } from './contract';
import type { HubOps, ToolText } from './contract';

/*
 * write_agent, write_rule, write_runbook and write_role: propose a new agent, rule, runbook or role
 * of the caller's user's, or a change to one (for a role, a new name: a role has nothing else; the
 * delete tools are deleteLibrary.ts). A rule or runbook may be given a project (projectId), which
 * the descriptions explain as library/projectItems.ts enforces it. write_project proposes one thing only, a new one-line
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

// How every proposal is filed and decided (library/changes.ts proposeChange), for every write tool.
const SUBMITTED =
  "Nothing changes now: the call files the change for the owner and returns at once (\"Submitted as change N for the owner's approval\"); the decision reaches you later as a hub message. Carry on meanwhile. Proposing again for the same item while your change to it still waits replaces that change; a decided one is never touched. Refused at once, with the reason: what the item's own save refuses, an id that is not the owner's, a change that changes nothing, or 25 of your changes already waiting. If the item changes before the owner decides, the change can only be rejected. To see or withdraw a change while it waits, use list_library_changes, read_library_change and withdraw_library_change. An approved change reaches the running sessions of the agents that have the item with the next message each is sent; no new session is needed.";

const APPROVAL = `${SUBMITTED} A field left out keeps its value (for a new item, its default) and a list replaces the whole list, so a repeated proposal repeats every field you want changed (a new item is matched by its name). A new item's id comes in the approval message.`;

// How roles work (library/agentLibrary.ts), told to every write tool before it proposes one.
const ROLE_MEANING =
  'An agent gets every rule and runbook that shares a role with it, so whatever sits on a broad role reaches every agent holding it.';

// What to check before putting something on a role, for the tools that do.
const ROLES = `${ROLE_MEANING} Keep roles narrow, and check with read_role who holds a role and what it carries before using it. A global rule or runbook with no role reaches no agent until it gets one or is attached to an agent (its ruleIds or runbookIds).`;

// What a project rule or runbook is (library/agentLibrary.ts reachesSession, projectItems.ts), told
// to write_rule and write_runbook, which set it.
const projectItem = (what: string, mirror = ''): string =>
  `A ${what} can belong to one project (projectId; list_projects lists them): it then reaches every session that runs in that project, whichever agent runs it, and no other session, with no role or attachment; its trigger works as usual inside those sessions. Prefer a project ${what} to a global one when it only matters in one project. A project ${what} takes no roles (give roleIds [] with projectId when it has some), and no agent can have it in ruleIds, runbookIds or the excluded lists; an existing ${what} becomes a project ${what} only once no agent has it by hand or excludes it (propose that on those agents with write_agent first). The project must be one of the owner's. Deleting the project deletes its ${what}s. Names stay unique across global and project ${what}s.${mirror}`;

// What the hub does with a project rule beyond the hub (rulesSync/), told to write_rule only.
const RULE_MIRROR =
  " The hub also writes a project rule to the project's repository as a file in .claude/rules/, through a pull request it opens (a request to merge it into the base branch for a project with no GitHub repository, which waits for the owner when the project's merge switch is on), so Claude Code users without the hub get it, and it imports rules found in that folder. Never edit .claude/rules yourself: change the rule here.";

// What to do when one agent must not get what a broad role would hand it.
const EXCLUDE =
  'To keep one agent from a rule or runbook its roles give it, propose excludedRuleIds or excludedRunbookIds on that agent with write_agent; a project rule or runbook cannot be excluded.';

export const WRITE_AGENT_DESCRIPTION = `Propose a new agent for the owner's library, or a change to one (give its agentId; read_agent lists them). ${APPROVAL} A new agent needs name, definition, defaultModel and defaultEffort. To delete an agent, use delete_agent. ${ROLES} A rule or runbook that belongs to a project (read_rule and read_runbook show its project) reaches the agent's sessions in that project by itself, and is refused in ruleIds, runbookIds and the excluded lists. mcpServerIds attaches the owner's remote MCP servers (read_tools lists their ids); it is the whole list, so repeat every server the agent keeps, and it goes through the same owner approval as every other field. An agent cannot add, edit or delete an MCP server or its key, only attach the ones the owner made.`;

export const WRITE_RULE_DESCRIPTION = `Propose a new rule for the owner's library, or a change to one (give its ruleId; read_rule lists them). ${APPROVAL} A new rule needs name, description, content and trigger, and a GLOB rule needs globs. Rule names are unique. To delete a rule, use delete_rule. ${projectItem('rule', RULE_MIRROR)} ${ROLES} ${EXCLUDE}`;

export const WRITE_ROLE_DESCRIPTION = `Propose a new role for the owner's library, or a new name for one (give its roleId; read_role lists them). ${APPROVAL} A role has only a name, unique ignoring case; who holds it and what it carries are set with roleIds on write_agent, write_rule and write_runbook, once its id is known. ${ROLE_MEANING} To delete a role, use delete_role.`;

export const WRITE_RUNBOOK_DESCRIPTION = `Propose a new runbook for the owner's library, or a change to one (give its runbookId; read_runbook lists them). ${APPROVAL} A new runbook needs name, description and content. Runbook names are unique. To delete a runbook, use delete_runbook. ${projectItem('runbook')} ${ROLES} ${EXCLUDE}`;

export const WRITE_PROJECT_DESCRIPTION = `Propose a new one-line description for one of the owner's projects (give its projectId; list_projects lists them with their descriptions). Nothing else about a project can be proposed: creating, renaming or deleting one, and where it lives, stay the owner's. ${SUBMITTED}`;

const targetId = (what: string): z.ZodOptional<z.ZodNumber> =>
  z
    .number()
    .int()
    .positive()
    .optional()
    .describe(`The ${what} to change; leave out to propose a new one`);

const reason = z
  .string()
  .min(1)
  .describe('Why you propose this change, up to 2000 characters; the owner reads it beside it');

const ids = (what: string): z.ZodOptional<z.ZodArray<z.ZodNumber>> =>
  z
    .array(z.number().int().positive())
    .optional()
    .describe(
      `Every ${what} id the agent has after the change; replaces the list (read_agent shows it now)`,
    );

// A library item's name: one line, unique where `unique` says.
const nameOf = (unique: string): z.ZodOptional<z.ZodString> =>
  z.string().optional().describe(`One line, 1 to 120 characters${unique}`);

// A rule's or runbook's roles: every agent holding one of them gets the item.
const itemRoles = (what: string): z.ZodOptional<z.ZodArray<z.ZodNumber>> =>
  z
    .array(z.number().int().positive())
    .optional()
    .describe(
      `Every id of the owner's roles the ${what} has after the change; replaces the list, and an empty list removes them all. Every agent holding one gets the ${what}`,
    );

// The project a rule or runbook belongs to.
const itemProject = (what: string): z.ZodOptional<z.ZodNullable<z.ZodNumber>> =>
  z
    .number()
    .int()
    .positive()
    .nullable()
    .optional()
    .describe(
      `The id of the owner's project the ${what} belongs to (list_projects lists them): it then reaches every session in that project and no other, and takes no roles. null makes it a global ${what}; leave out to keep its project (a new ${what} is global)`,
    );

// An agent's roles: it gets every rule and runbook they carry.
const agentRoles = z
  .array(z.number().int().positive())
  .optional()
  .describe(
    "Every id of the owner's roles the agent holds after the change; replaces the list (read_agent shows it now). The agent gets every rule and runbook they carry, less its exclusions",
  );

const agentInput = {
  agentId: targetId('agent'),
  reason,
  name: nameOf('; agent names may repeat'),
  description: z
    .string()
    .nullable()
    .optional()
    .describe('What the agent is for: one line, 1 to 255 characters; null clears it'),
  definition: z.string().optional().describe("The agent's own system prompt, whole; may be empty"),
  defaultModel: z.enum(claudeModel).optional(),
  defaultEffort: z.enum(claudeEffort).optional(),
  tools: z
    .array(z.string())
    .optional()
    .describe(
      'Every tool the agent has after the change, by name; replaces the list (read_agent shows it now). Dispatch, consult and ask tools come from org lines, not from this list. The ssh tool cannot be named here: the user grants it with SSH access on the Tools tab of the agent, and the request is refused if the list names it',
    ),
  roleIds: agentRoles,
  ruleIds: ids('rule attached by hand (read_rule lists them), never a project rule'),
  runbookIds: ids('runbook attached by hand (read_runbook lists them), never a project runbook'),
  projectIds: ids('project it may be started in (list_projects shows the projects and their ids)'),
  mcpServerIds: ids(
    "remote MCP server it uses, one of the owner's own (read_tools lists them with their mcpServerId); it gets that server's tools as mcp__<name>__<tool> in its work sessions, the hub connecting for it so the server's API key never reaches the agent. An id that is not the owner's is refused; left out, the agent keeps its current servers; an empty list removes them all",
  ),
  excludedRuleIds: ids(
    'rule it must not get although a role brings it in, never one in ruleIds nor a project rule',
  ),
  excludedRunbookIds: ids(
    'runbook it must not get although a role brings it in, never one in runbookIds nor a project runbook',
  ),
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
  name: nameOf(', unique among rules'),
  description: z
    .string()
    .optional()
    .describe('One line, 1 to 255 characters; for a RELEVANCE rule it says when the rule applies'),
  trigger: z
    .enum(Object.values(triggerBy))
    .optional()
    .describe(
      'When the rule reaches an agent: ALWAYS, on files matching globs (GLOB), or RELEVANCE',
    ),
  globs: z
    .array(z.string())
    .optional()
    .describe("A GLOB rule's file patterns; replaces the list. Only a GLOB rule has globs"),
  content: z.string().optional().describe("The rule's text, whole; not empty"),
  roleIds: itemRoles('rule'),
  projectId: itemProject('rule'),
};

const runbookInput = {
  runbookId: targetId('runbook'),
  reason,
  name: nameOf(', unique among runbooks'),
  description: z
    .string()
    .optional()
    .describe('What the runbook is for: one line, 1 to 255 characters'),
  content: z.string().optional().describe("The runbook's text, whole; not empty"),
  roleIds: itemRoles('runbook'),
  projectId: itemProject('runbook'),
};

const roleInput = {
  roleId: targetId('role'),
  reason,
  name: z
    .string()
    .optional()
    .describe('One line, 1 to 120 characters, unique ignoring case; required for a new role'),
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
  proposal: LibraryToolProposal,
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
