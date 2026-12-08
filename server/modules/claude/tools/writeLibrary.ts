import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { boardScopes, watchKinds } from '../../../../shared/validation/Board';
import { claudeEffort, claudeModel } from '../../../../shared/validation/Claude';
import { triggerBy } from '../../../../shared/validation/Rule';
import type { LibraryToolProposal } from '../../../../shared/validation/LibraryChange';
import { failure, toolText } from './contract';
import type { HubOps, ToolText } from './contract';
import type { ProposeOutcome } from './libraryChangeOps';

/*
 * write_agent, write_rule, write_runbook and write_role: propose a new agent, rule, runbook or role
 * of the caller's user's, or a change to one (for a role, a new name: a role has nothing else; the
 * delete tools are deleteLibrary.ts). A rule or runbook may be given a project (projectId), which
 * toolGroups/libraryBlock.ts explains as library/projectItems.ts enforces it; the text the write and
 * delete tools share (filing, merging, roles) is that block's. write_project proposes one thing only, a new one-line
 * description for an existing project: no new project, no new name, nothing about where it lives
 * or what account it runs on, since those decide what code an agent runs and stay the owner's.
 * None of them changes the library. Each call records a change request
 * for the owner (sessions/hubLibraryWrite.ts, library/changes.ts) and returns at once with its
 * number; the owner approves or rejects it from the Inbox, the hub applies an approved one, and the
 * proposing session is sent a hub message with the decision (sessions/changeDecisions.ts). A field
 * left out keeps the item's value; a list given replaces the whole list. A proposal for an item that
 * already has a pending change replaces it when it is from the same job as one of its authors (a
 * revision), else is merged into that card, and the reply names it and its authors; a clash is
 * refused (onPending writes on top of the card). The proposal is checked
 * as the item's own save checks it, so a refusal comes back as this call's error and the owner never
 * sees it. Granted by attaching each to the agent (shared/validation/Claude.ts attachedHubTools).
 */

// What a rule's or runbook's mirror into the project's repository is (rulesSync/), told to write_rule
// only; its wording is pinned by rules-sync-tool-text.test.ts.
const RULE_MIRROR =
  "The hub also writes a project rule to the project's repository as a file in .claude/rules/, through a pull request it opens (a request to merge it into the base branch for a project with no GitHub repository, which waits for the owner when the project's merge switch is on), and imports rules found in that folder. Never edit .claude/rules yourself: change the rule here.";

export const WRITE_AGENT_DESCRIPTION =
  "Propose a new agent, or a change to one, for the owner's approval. A new agent needs name, definition, defaultModel and defaultEffort. read_agent shows its current tools and lists. An agent cannot add, edit or delete an MCP server or its key, only attach the owner's.";

export const WRITE_RULE_DESCRIPTION = `Propose a new rule, or a change to one, for the owner's approval. A new rule needs name, description, content and trigger, and a GLOB rule needs globs. ${RULE_MIRROR}`;

export const WRITE_ROLE_DESCRIPTION =
  "Propose a new role, or a new name for one, for the owner's approval. A role has only a name: who holds it and what it carries are set with roleIds on write_agent, write_rule and write_runbook, once its id is known.";

export const WRITE_RUNBOOK_DESCRIPTION =
  "Propose a new runbook, or a change to one, for the owner's approval. A new runbook needs name, description and content.";

export const WRITE_PROJECT_DESCRIPTION =
  "Propose a new one-line description for one of the owner's projects, for the owner's approval. Nothing else about a project can be proposed: creating, renaming or deleting one, and where it lives, are the owner's.";

const targetId = (what: string, lister: string): z.ZodOptional<z.ZodNumber> =>
  z
    .number()
    .int()
    .positive()
    .optional()
    .describe(`The ${what} to change (${lister} lists them); leave out to propose a new one`);

const reason = z
  .string()
  .min(1)
  .describe('Why you propose this, up to 2000 characters; the owner reads it beside the change');

const onPending = z
  .number()
  .int()
  .positive()
  .optional()
  .describe(
    'The waiting change a clash refusal named, to write on top of it; leave out otherwise. Refused when that change is not waiting for this item',
  );

// An agent's list of ids; `what` completes "Every ... the agent has after the change".
const ids = (what: string, extra = ''): z.ZodOptional<z.ZodArray<z.ZodNumber>> =>
  z
    .array(z.number().int().positive())
    .optional()
    .describe(`Every ${what} the agent has after the change${extra}`);

// A library item's name: one line, unique where `unique` says.
const nameOf = (unique: string): z.ZodOptional<z.ZodString> =>
  z.string().optional().describe(`One line, 1 to 120 characters${unique}`);

// A rule's or runbook's roles: every agent holding one of them gets the item.
const itemRoles = (what: string): z.ZodOptional<z.ZodArray<z.ZodNumber>> =>
  z
    .array(z.number().int().positive())
    .optional()
    .describe(
      `Every id of the owner's roles the ${what} has after the change (read_role lists them)`,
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
      `The id of the owner's project the ${what} belongs to (list_projects lists them); null makes it global; leave out to keep its project (a new ${what} is global)`,
    );

// An agent's roles: it gets every rule and runbook they carry.
const agentRoles = z
  .array(z.number().int().positive())
  .optional()
  .describe(
    "Every id of the owner's roles the agent holds after the change (read_role lists them)",
  );

const agentInput = {
  agentId: targetId('agent', 'read_agent'),
  reason,
  onPending,
  name: nameOf('; agent names may repeat'),
  description: z
    .string()
    .nullable()
    .optional()
    .describe('What the agent is for: one line, 1 to 255 characters; null clears it'),
  definition: z.string().optional().describe("The agent's system prompt, whole; may be empty"),
  defaultModel: z.enum(claudeModel).optional(),
  defaultEffort: z.enum(claudeEffort).optional(),
  tools: z
    .array(z.string())
    .optional()
    .describe(
      "Every tool the agent has after the change, by name; an unknown or retired name is refused. Dispatch, consult and ask tools come from org lines, not from this list. The ssh tools cannot be named: the owner grants them as SSH access on the agent's Tools tab, and a list naming one is refused",
    ),
  roleIds: agentRoles,
  ruleIds: ids('rule id attached by hand', ' (read_rule lists them); never a project rule'),
  runbookIds: ids(
    'runbook id attached by hand',
    ' (read_runbook lists them); never a project runbook',
  ),
  projectIds: ids(
    'project id attached by hand, which lets the agent be started in it',
    " (list_projects lists them); projects its org group links are the owner's to set and are neither shown nor changed here",
  ),
  mcpServerIds: ids(
    "id of an MCP server of the owner's",
    '; read_tools lists them with their mcpServerId. The agent gets its tools as mcp__<name>__<tool>',
  ),
  excludedRuleIds: ids(
    'rule id it must not get although a role brings it in',
    '; never one in ruleIds nor a project rule',
  ),
  excludedRunbookIds: ids(
    'runbook id it must not get although a role brings it in',
    '; never one in runbookIds nor a project runbook',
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
  ruleId: targetId('rule', 'read_rule'),
  reason,
  onPending,
  name: nameOf(', unique among rules'),
  description: z
    .string()
    .optional()
    .describe('One line, 1 to 255 characters; for a RELEVANCE rule, when the rule applies'),
  trigger: z
    .enum(Object.values(triggerBy))
    .optional()
    .describe(
      'ALWAYS puts the rule in the prompt from the start; GLOB delivers it when the agent reads, edits or writes a file matching globs (not through Bash); RELEVANCE delivers it, once per session, with a message a model judges it applies to',
    ),
  globs: z
    .array(z.string())
    .optional()
    .describe("A GLOB rule's file patterns; only a GLOB rule has globs"),
  content: z.string().optional().describe("The rule's text, whole; not empty"),
  roleIds: itemRoles('rule'),
  projectId: itemProject('rule'),
};

const runbookInput = {
  runbookId: targetId('runbook', 'read_runbook'),
  reason,
  onPending,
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
  roleId: targetId('role', 'read_role'),
  reason,
  onPending,
  name: z
    .string()
    .optional()
    .describe('One line, 1 to 120 characters, unique ignoring case; needed for a new role'),
};

const projectInput = {
  projectId: z
    .number()
    .int()
    .positive()
    .describe('The project whose description to change (list_projects lists them)'),
  reason,
  onPending,
  description: z
    .string()
    .describe('The new description: one line, at most 255 characters; empty clears it'),
};

// What the call answers once the change is filed: a new card, one that replaced a waiting request
// of the same job (naming the other agents whose text on it is gone), or the card it was merged into
// and who else wrote to it.
export const submittedText = ({
  changeId,
  replacedChangeId,
  replacedAuthors,
  foldedInto,
  authors,
}: ProposeOutcome): string => {
  let outcome = 'It is a new inbox item.';
  if (foldedInto !== null) {
    outcome = `It was merged into change ${foldedInto}, the one inbox item waiting for this (written by ${authors.join(', ')}): your fields are on it with your reason beside the others'.`;
  } else if (replacedChangeId !== null) {
    const alsoHolds =
      authors.length > 1
        ? ` It also holds the edits other agents made to that change (written by ${authors.join(', ')}).`
        : '';
    outcome =
      replacedAuthors.length === 0
        ? `It replaced change ${replacedChangeId}, which was still waiting (yours), so the owner has one inbox item for this and it is your newest version.${alsoHolds}`
        : `It replaced change ${replacedChangeId}, which was still waiting and was written by ${replacedAuthors.join(', ')}, not you (the same job as you). Your change was built from your fields alone, so what change ${replacedChangeId} set that you did not give is gone from the owner's card, and they were told by a hub message. The owner has one inbox item for this and it is your version.${alsoHolds}`;
  }
  return `Submitted as change ${changeId} for the owner's approval. ${outcome} You will get a message with the decision.`;
};

// Files the proposal and answers with its number, or the refusal; write_org's too (writeOrg.ts).
export const submitChange = async (
  ops: HubOps,
  proposal: LibraryToolProposal,
): Promise<ToolText> => {
  try {
    return toolText(submittedText(await ops.proposeLibraryChange(proposal)));
  } catch (error) {
    return failure('Proposal refused', error);
  }
};

export const writeAgentTool = (ops: HubOps): ReturnType<typeof tool<typeof agentInput>> =>
  tool(
    'write_agent',
    WRITE_AGENT_DESCRIPTION,
    agentInput,
    async ({ agentId, reason: why, onPending: pending, ...fields }) =>
      submitChange(ops, {
        kind: 'agent',
        targetId: agentId ?? null,
        reason: why,
        onPending: pending,
        fields,
      }),
  );

export const writeRuleTool = (ops: HubOps): ReturnType<typeof tool<typeof ruleInput>> =>
  tool(
    'write_rule',
    WRITE_RULE_DESCRIPTION,
    ruleInput,
    async ({ ruleId, reason: why, onPending: pending, ...fields }) =>
      submitChange(ops, {
        kind: 'rule',
        targetId: ruleId ?? null,
        reason: why,
        onPending: pending,
        fields,
      }),
  );

export const writeRunbookTool = (ops: HubOps): ReturnType<typeof tool<typeof runbookInput>> =>
  tool(
    'write_runbook',
    WRITE_RUNBOOK_DESCRIPTION,
    runbookInput,
    async ({ runbookId, reason: why, onPending: pending, ...fields }) =>
      submitChange(ops, {
        kind: 'runbook',
        targetId: runbookId ?? null,
        reason: why,
        onPending: pending,
        fields,
      }),
  );

export const writeRoleTool = (ops: HubOps): ReturnType<typeof tool<typeof roleInput>> =>
  tool(
    'write_role',
    WRITE_ROLE_DESCRIPTION,
    roleInput,
    async ({ roleId, reason: why, onPending: pending, ...fields }) =>
      submitChange(ops, {
        kind: 'role',
        targetId: roleId ?? null,
        reason: why,
        onPending: pending,
        fields,
      }),
  );

export const writeProjectTool = (ops: HubOps): ReturnType<typeof tool<typeof projectInput>> =>
  tool(
    'write_project',
    WRITE_PROJECT_DESCRIPTION,
    projectInput,
    async ({ projectId, reason: why, onPending: pending, description }) =>
      submitChange(ops, {
        kind: 'project',
        targetId: projectId,
        reason: why,
        onPending: pending,
        fields: { description },
      }),
  );
