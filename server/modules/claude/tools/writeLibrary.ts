import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { boardScopes, watchKinds } from '../../../../shared/validation/Board';
import { claudeEffort, claudeModel } from '../../../../shared/validation/Claude';
import { triggerBy } from '../../../../shared/validation/Rule';
import { NOTE_MAX_LENGTH } from '../../../../shared/validation/LibraryChange';
import type { LibraryToolProposal } from '../../../../shared/validation/LibraryChange';
import {
  LIBRARY_DESCRIPTION_MAX,
  LIBRARY_NAME_MAX,
} from '../../../../shared/validation/LibraryItem';
import { HubToolError, failure, toolText } from './contract';
import type { HubOps, ToolText } from './contract';
import type { ProposeOutcome } from './libraryChangeOps';
import { textEditsInput } from './textEditsInput';

const RULE_MIRROR =
  "The hub also writes a project rule to the project's repository as a file in .claude/rules/, through a pull request it opens (a request to merge it into the base branch for a project with no GitHub repository, which waits for the owner when the project's merge switch is on), and imports rules found in that folder.";

export const WRITE_AGENT_DESCRIPTION =
  "Sets or changes an agent's name, description, definition, model, effort, tools, roles, rules, runbooks, projects, MCP servers, default watch and board scope. A new agent needs name, definition, defaultModel and defaultEffort. read_agent shows its current tools and lists. An agent cannot add, edit or delete an MCP server or its key, only attach the owner's.";

export const WRITE_RULE_DESCRIPTION = `Sets or changes a rule's name, description, trigger, globs, content, roles and project. A new rule needs name, description, content and trigger, and a GLOB rule needs globs. ${RULE_MIRROR}`;

export const WRITE_ROLE_DESCRIPTION =
  "Sets a role's name, or creates the role. A role has only a name: who holds it and what it carries are set with roleIds on write_agent, write_rule and write_runbook, once its id is known.";

export const WRITE_RUNBOOK_DESCRIPTION =
  "Sets or changes a runbook's name, description, content, roles and project. A new runbook needs name, description and content.";

export const WRITE_PROJECT_DESCRIPTION =
  "Sets the one-line description of one of the owner's projects. It is the only thing about a project that can be proposed: creating, renaming or deleting a project, and where it lives, are the owner's.";

const targetId = (what: string, lister: string): z.ZodOptional<z.ZodNumber> =>
  z
    .number()
    .int()
    .positive()
    .optional()
    .describe(`The ${what} to change (${lister} lists them); leave out to propose a new one`);

const reason = z.string().min(1).max(NOTE_MAX_LENGTH);

// The edits of an item's long text: the version of the text they were written against goes with them.
const editsOf = (
  what: string,
  reader: string,
): { edits: ReturnType<typeof textEditsInput>; version: z.ZodOptional<z.ZodString> } => ({
  edits: textEditsInput({
    ofText: `the ${what}`,
  }),
  version: z
    .string()
    .min(1)
    .optional()
    .describe(
      `Required with edits: the ${what}'s Version from ${reader}. A different one is refused`,
    ),
});

const onPending = z.number().int().positive().optional();

// An agent's list of ids.
const ids = (what: string): z.ZodOptional<z.ZodArray<z.ZodNumber>> =>
  z.array(z.number().int().positive()).optional().describe(what);

// A library item's name: one line, unique where `unique` says.
const nameOf = (unique: string): z.ZodOptional<z.ZodString> =>
  z.string().min(1).max(LIBRARY_NAME_MAX).optional().describe(`One line${unique}`);

// A rule's or runbook's roles: every agent holding one of them gets the item.
const itemRoles = (what: string): z.ZodOptional<z.ZodArray<z.ZodNumber>> =>
  z
    .array(z.number().int().positive())
    .optional()
    .describe(
      `Every id of the owner's roles the ${what} has after the change (read_role lists them)`,
    );

// The project a rule or runbook belongs to; toolGroups/libraryBlock.ts says what it does.
const itemProject = z.number().int().positive().nullable().optional();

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
    .min(1)
    .max(LIBRARY_DESCRIPTION_MAX)
    .nullable()
    .optional()
    .describe('What the agent is for, on one line; null clears it'),
  definition: z.string().optional().describe("The agent's system prompt, whole; may be empty"),
  ...editsOf('definition', 'read_agent, or read_library_change with onPending'),
  defaultModel: z.enum(claudeModel).optional(),
  defaultEffort: z.enum(claudeEffort).optional(),
  tools: z
    .array(z.string())
    .optional()
    .describe(
      "Every tool the agent has after the change, by name; an unknown or retired name is refused. Dispatch, consult and ask tools come from org lines, not from this list. The ssh tools cannot be named: the owner grants them as SSH access on the agent's Tools tab, and a list naming one is refused",
    ),
  roleIds: agentRoles,
  ruleIds: ids('Rules attached by hand (read_rule lists them); never a project rule'),
  runbookIds: ids('Runbooks attached by hand (read_runbook lists them); never a project runbook'),
  projectIds: ids(
    "Projects attached by hand, which lets the agent be started in them (list_projects lists them); projects its org group links are the owner's to set and are neither shown nor changed here",
  ),
  mcpServerIds: ids(
    "The owner's MCP servers; read_tools lists them with their mcpServerId. The agent gets its tools as mcp__<name>__<tool>",
  ),
  excludedRuleIds: ids(
    'Rules it must not get although a role brings them in; never one already in ruleIds',
  ),
  excludedRunbookIds: ids('Runbooks it must not get, under the same limits as excludedRuleIds'),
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
    .min(1)
    .max(LIBRARY_DESCRIPTION_MAX)
    .optional()
    .describe('One line; for a RELEVANCE rule, when the rule applies'),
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
  ...editsOf('content', 'read_rule, or read_library_change with onPending'),
  roleIds: itemRoles('rule'),
  projectId: itemProject,
};

const runbookInput = {
  runbookId: targetId('runbook', 'read_runbook'),
  reason,
  onPending,
  name: nameOf(', unique among runbooks'),
  description: z
    .string()
    .min(1)
    .max(LIBRARY_DESCRIPTION_MAX)
    .optional()
    .describe('What the runbook is for, on one line'),
  content: z.string().optional().describe("The runbook's text, whole; not empty"),
  ...editsOf('content', 'read_runbook, or read_library_change with onPending'),
  roleIds: itemRoles('runbook'),
  projectId: itemProject,
};

const roleInput = {
  roleId: targetId('role', 'read_role'),
  reason,
  onPending,
  name: z
    .string()
    .min(1)
    .max(LIBRARY_NAME_MAX)
    .optional()
    .describe('One line, unique ignoring case; needed for a new role'),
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
    .max(LIBRARY_DESCRIPTION_MAX)
    .describe('The new description, on one line; empty clears it'),
};

const textNoteText = (
  { how, field }: NonNullable<ProposeOutcome['textNote']>,
  replacedChangeId: number | null,
): string =>
  how === 'editsOnPending'
    ? ` Your edits were applied on top of change ${replacedChangeId}'s ${field}, so the new change holds its edit and yours.`
    : ` Warning: change ${replacedChangeId} held an edit of the ${field} that is gone unless the new text includes it.`;

// What the call answers once the change is filed: a new card, one that replaced a waiting request
// of the same job (naming the other agents whose text on it is gone), or the card it was merged into
// and who else wrote to it.
export const submittedText = ({
  changeId,
  replacedChangeId,
  replacedAuthors,
  textNote,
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
  const text = textNote === null ? '' : textNoteText(textNote, replacedChangeId);
  return `Submitted as change ${changeId} for the owner's approval. ${outcome}${text} It is held: it stays out of the owner's Inbox until an agent holding release_library_change releases it, and every write to it holds it again. You will get a message with the decision.`;
};

// The proposal's edits, or the refusal when edits and version are not given together.
const textEditsOf = (
  edits:
    | ReadonlyArray<{ oldText: string; newText: string; replaceAll?: boolean | undefined }>
    | undefined,
  version: string | undefined,
): { textEdits: LibraryToolProposal['textEdits'] } | { refusal: ToolText } => {
  if (edits === undefined && version === undefined) return { textEdits: undefined };
  if (edits === undefined || version === undefined) {
    return {
      refusal: failure(
        'Proposal refused',
        new HubToolError(
          'Give edits and version together: the version is the text the edits start from.',
        ),
      ),
    };
  }
  return { textEdits: { version, edits } };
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
    async ({ agentId, reason: why, onPending: pending, edits, version, ...fields }) => {
      const given = textEditsOf(edits, version);
      if ('refusal' in given) return given.refusal;
      return submitChange(ops, {
        kind: 'agent',
        targetId: agentId ?? null,
        reason: why,
        onPending: pending,
        textEdits: given.textEdits,
        fields,
      });
    },
  );

export const writeRuleTool = (ops: HubOps): ReturnType<typeof tool<typeof ruleInput>> =>
  tool(
    'write_rule',
    WRITE_RULE_DESCRIPTION,
    ruleInput,
    async ({ ruleId, reason: why, onPending: pending, edits, version, ...fields }) => {
      const given = textEditsOf(edits, version);
      if ('refusal' in given) return given.refusal;
      return submitChange(ops, {
        kind: 'rule',
        targetId: ruleId ?? null,
        reason: why,
        onPending: pending,
        textEdits: given.textEdits,
        fields,
      });
    },
  );

export const writeRunbookTool = (ops: HubOps): ReturnType<typeof tool<typeof runbookInput>> =>
  tool(
    'write_runbook',
    WRITE_RUNBOOK_DESCRIPTION,
    runbookInput,
    async ({ runbookId, reason: why, onPending: pending, edits, version, ...fields }) => {
      const given = textEditsOf(edits, version);
      if ('refusal' in given) return given.refusal;
      return submitChange(ops, {
        kind: 'runbook',
        targetId: runbookId ?? null,
        reason: why,
        onPending: pending,
        textEdits: given.textEdits,
        fields,
      });
    },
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
