import type { Optional } from '../utils/Optional';
import * as v from 'valibot';
import { normalizeMarkdown } from '../utils/libraryText';
import { AgentBoardGrantsSchema, boardScopes, taskStatuses, watchKinds } from './Board';
import {
  claudeEffort,
  claudeModel,
  claudeTools,
  hubTools,
  isRetiredHubTool,
  isSshToolName,
  retiredHubTools,
  sshToolInListMessage,
} from './Claude';
import { ContextBreakdownSchema } from './ContextBreakdown';
import { AgentRuleSectionSchema, AgentRunbookSectionSchema } from './AgentLibrary';
import { IdListSchema, overlaps } from './IdList';
import { LibraryDescriptionSchema, LibraryNameSchema } from './LibraryItem';
import { RoleSummarySchema } from './Role';

// An agent's roles, rules, runbooks, projects and MCP servers are join tables (AgentRole, AgentRule,
// AgentRunbook, AgentProject, AgentMcpServer), and its exclusions two more (AgentRuleExclusion,
// AgentRunbookExclusion), so each link carries a foreign key.
export const AgentSchema = v.object({
  id: v.number(),
  userId: v.number(),
  name: v.string(),
  // one line saying what the agent is for, as a rule's or runbook's description is (LibraryItem.ts);
  // null until the user writes one. It is for the people picking the agent and is never sent to a
  // model, so editing it does not touch the token counts.
  description: v.nullable(v.string()),
  definition: v.string(),
  defaultModel: v.enum(claudeModel),
  defaultEffort: v.enum(claudeEffort),
  tools: v.array(v.string()),
  // tokens of the definition and of the SDK's tools' schemas (the hub's own tools are counted by
  // the context breakdown); null until measured, and again after either changes (migration 16)
  definitionTokens: v.nullable(v.number()),
  toolsTokens: v.nullable(v.number()),
  // the task board (migration 52): what the agent watches by default (the card, or its whole plan)
  // and which cards it sees; `reach` is the cards of its own and its reports, `all` every card
  // (.claude/plans/board-contract.md). Set by the owner only: the library change requests an agent
  // files (LibraryChange.ts AgentChangeFieldsSchema) leave both out, so an agent cannot widen its own view.
  defaultWatch: v.picklist(watchKinds),
  boardScope: v.picklist(boardScopes),
  // the verifier lens (migration 82): a short label such as "security" or "code" that makes the
  // agent usable as a verifier of finished cards (server/modules/board/verify.ts); null for an agent
  // that is no verifier. Set by the owner only, like the two above.
  verifierLens: v.nullable(v.string()),
  // the board admin switch (migration 127): on, the agent assigns any card to any agent, edits any
  // card and sees every card (server/modules/board/permission.ts). Set by the owner only, like the
  // settings above, and not even proposable: a library change request cannot carry it.
  boardAdmin: v.boolean(),
  createdAt: v.date(),
  updatedAt: v.date(),
});

// A verifier lens as the owner writes it: lowercase letters, digits and hyphens, 1 to 40, starting
// with a letter or digit (the database's agents_verifierLens_check).
export const VerifierLensSchema = v.pipe(
  v.string(),
  v.regex(
    /^[a-z0-9][a-z0-9-]{0,39}$/,
    'A verifier lens is 1 to 40 lowercase letters, digits or hyphens, such as "security"',
  ),
);

// A set of tools stored as one canonical list (no duplicates, alphabetical), so the same set is
// always the same value: the database compares it to decide whether the tool count is stale. The
// SDK's tools and the hub's own (hubTools) share the list, except the ssh tool, which only the user's
// per-agent SSH access gives and so is refused here. A hub tool listed here is served only
// when it is attach-granted (attachedHubTools); the agent's org chart lines alone grant the others
// (server/modules/org/reach.ts grantedHubTools), and its board settings add the board tools they
// need (Board.ts boardHeldTools).
export const AgentToolsSchema = v.pipe(
  v.array(
    v.pipe(
      v.string(),
      v.check(
        (name) => !isRetiredHubTool(name),
        (issue) =>
          `${String(issue.input)} was retired; use ${retiredHubTools[String(issue.input)] ?? 'its replacement'}`,
      ),
      v.check(
        (name) => !isSshToolName(name),
        (issue) => sshToolInListMessage(String(issue.input)),
      ),
      v.picklist([...claudeTools, ...hubTools]),
    ),
  ),
  // plain string order, not localeCompare: the canonical list must not depend on the locale
  v.transform((tools) => [...new Set(tools)].sort((a, b) => (a < b ? -1 : 1))),
);

// What a user submits when creating an agent; the output is what gets stored. `definition` is the
// agent's own system prompt and may be empty; like a rule's content it is stored as it is injected.
// The roles, rules, runbooks and projects an agent uses are part of the agent, so they travel in
// the same body. A project attached here is the agent's permission to be launched in it: an agent
// can only ever work in a project on this list.
//
// `roleIds` may be empty: an agent with no role gets only what is attached to it by hand, which is
// every existing agent today. `ruleIds` and `runbookIds` are what is attached by hand, on top of
// what the roles bring in. `excludedRuleIds` and `excludedRunbookIds` are items the agent does not
// want although a role brings them in; an exclusion is stored whether or not a role brings the
// item in now, and an item cannot be both attached and excluded.
const agentEntries = {
  name: LibraryNameSchema,
  description: v.optional(v.nullable(LibraryDescriptionSchema), null),
  definition: v.pipe(v.string(), v.transform(normalizeMarkdown)),
  defaultModel: v.enum(claudeModel),
  defaultEffort: v.enum(claudeEffort),
  tools: v.optional(AgentToolsSchema, []),
  roleIds: v.optional(IdListSchema, []),
  ruleIds: v.optional(IdListSchema, []),
  runbookIds: v.optional(IdListSchema, []),
  projectIds: v.optional(IdListSchema, []),
  mcpServerIds: v.optional(IdListSchema, []),
  excludedRuleIds: v.optional(IdListSchema, []),
  excludedRunbookIds: v.optional(IdListSchema, []),
  defaultWatch: v.optional(v.picklist(watchKinds), 'task'),
  boardScope: v.optional(v.picklist(boardScopes), 'reach'),
  verifierLens: v.optional(v.nullable(VerifierLensSchema), null),
};

// An update replaces the agent's whole set of roles, rules, runbooks, projects and exclusions, so
// every list is required: a client that leaves one out would otherwise clear it without meaning to.
//
// `mcpServerIds` is the agent's remote MCP servers (McpServer.ts): given, it replaces the list; left
// out it keeps the stored one, so a client written before MCP servers existed neither fails nor
// detaches them.
//
// `description` is an exception too: left out it keeps the stored one (there is nothing to lose by
// leaving a one-line summary alone), and null clears it. `defaultWatch` and `boardScope` are the
// same: left out they keep the stored value, and so is `verifierLens`, where null clears it. A
// library change request carries both (an agent may propose widening its own boardScope, since
// nothing applies until the owner approves it).
//
// `boardGrants` is the agent's board edit access: the statuses whose cards it may move out of (its
// boardGrants rows, the ones PUT /board/grants lists for every agent at once). Left out it keeps the
// rows, [] clears them, and a list replaces this agent's rows only, in the same transaction as the
// agent. A library change request never carries it: only the owner sets it.
//
// `boardAdmin` is the board admin switch (migration 127): left out it keeps the stored value. Only
// this route takes it: a library change request never carries it (changeKinds.ts agentFields keeps
// to the fields the request may set), and an agent created through one starts with it off.
const agentUpdateEntries = {
  ...agentEntries,
  description: v.optional(v.nullable(LibraryDescriptionSchema)),
  defaultWatch: v.optional(v.picklist(watchKinds)),
  boardScope: v.optional(v.picklist(boardScopes)),
  verifierLens: v.optional(v.nullable(VerifierLensSchema)),
  boardGrants: v.optional(AgentBoardGrantsSchema),
  boardAdmin: v.optional(v.boolean()),
  roleIds: IdListSchema,
  ruleIds: IdListSchema,
  runbookIds: IdListSchema,
  projectIds: IdListSchema,
  mcpServerIds: v.optional(IdListSchema),
  excludedRuleIds: IdListSchema,
  excludedRunbookIds: IdListSchema,
};

export const AgentInputSchema = v.pipe(
  v.object(agentEntries),
  v.forward(
    v.partialCheck(
      [['ruleIds'], ['excludedRuleIds']],
      (agent) => !overlaps(agent.ruleIds, agent.excludedRuleIds),
      'A rule cannot be both attached and excluded',
    ),
    ['excludedRuleIds'],
  ),
  v.forward(
    v.partialCheck(
      [['runbookIds'], ['excludedRunbookIds']],
      (agent) => !overlaps(agent.runbookIds, agent.excludedRunbookIds),
      'A runbook cannot be both attached and excluded',
    ),
    ['excludedRunbookIds'],
  ),
);

export const AgentUpdateSchema = v.pipe(
  v.object(agentUpdateEntries),
  v.forward(
    v.partialCheck(
      [['ruleIds'], ['excludedRuleIds']],
      (agent) => !overlaps(agent.ruleIds, agent.excludedRuleIds),
      'A rule cannot be both attached and excluded',
    ),
    ['excludedRuleIds'],
  ),
  v.forward(
    v.partialCheck(
      [['runbookIds'], ['excludedRunbookIds']],
      (agent) => !overlaps(agent.runbookIds, agent.excludedRunbookIds),
      'A runbook cannot be both attached and excluded',
    ),
    ['excludedRunbookIds'],
  ),
);

export type AgentInput = v.InferOutput<typeof AgentInputSchema>;

export type AgentAttributes = v.InferOutput<typeof AgentSchema>;

// A project that reaches an agent through the org group its seat is in (Org.ts), not by hand.
export const AgentGroupProjectSchema = v.object({
  projectId: v.number(),
  groupId: v.number(),
  groupName: v.string(),
});

export type AgentGroupProject = v.InferOutput<typeof AgentGroupProjectSchema>;

// An agent as the API returns it: the row plus the ids of the roles, rules, runbooks, projects and
// remote MCP servers (McpServer.ts) it uses and of the items it excludes. `ruleIds` and `runbookIds` are only what is attached by
// hand; what the roles add is in the detail's `rules` and `runbooks`. `boardGrants` are the
// statuses it holds a boardGrants row on, in the board's order (Board.ts taskStatuses). `projectIds`
// are the projects attached by hand, the ones a save replaces; `groupProjects` are the further
// projects its seat's group is linked to, one entry per project, by project id. The agent may use
// both (server/modules/projects/agentAccess.ts).
export const AgentViewSchema = v.object({
  ...AgentSchema.entries,
  boardGrants: v.array(v.picklist(taskStatuses)),
  roleIds: v.array(v.number()),
  excludedRuleIds: v.array(v.number()),
  excludedRunbookIds: v.array(v.number()),
  ruleIds: v.array(v.number()),
  runbookIds: v.array(v.number()),
  projectIds: v.array(v.number()),
  groupProjects: v.array(AgentGroupProjectSchema),
  mcpServerIds: v.array(v.number()),
});

export type AgentView = v.InferOutput<typeof AgentViewSchema>;

/*
 * What a client shows about an agent that is not stored on it, worked out by the server when the
 * row is sent (library/agentStatus.ts), so the list needs no per-agent request:
 *  live            the agent has a running session (a turn running now, the count the hub's
 *                  maxRunningSessions limit is held against).
 *  promptTokens    what the agent sends the model before the first message, the same figure as the
 *                  GET's contextBreakdown.upFrontTokens.
 *  promptComplete  false while something it is made of is unmeasured; promptTokens is then a lower
 *                  bound and a client shows it as pending.
 */
export const AgentStatusSchema = v.object({
  live: v.boolean(),
  promptTokens: v.number(),
  promptComplete: v.boolean(),
});

// An agent as the list, a save and the socket's `rowUpdated` send it: the view plus its status.
export const AgentListViewSchema = v.object({
  ...AgentViewSchema.entries,
  ...AgentStatusSchema.entries,
});

export type AgentListView = v.InferOutput<typeof AgentListViewSchema>;

// One agent as its own GET returns it: the list view plus what the agent sends the model before the
// conversation starts, and why each rule and runbook is or is not in the agent (AgentLibrary.ts).
// Computed on each read and never stored, so the list endpoint leaves them out. `roles` are the
// agent's roles in the order the library groups use (by name, ignoring case). `grantedHubTools` are
// the hub tools it is granted: by its org chart lines, plus the attach-granted ones named in `tools`
// (attachedHubTools), plus the board tools its boardScope, boardGrants and boardAdmin hold (Board.ts
// boardHeldTools, which says which setting holds each); any other hub tool named in `tools` grants
// nothing. A rule's or runbook's
// token count arriving later (a rowUpdated message) changes figures here, so a client showing an
// agent's detail reloads it then.
export const AgentDetailSchema = v.object({
  ...AgentListViewSchema.entries,
  roles: v.array(RoleSummarySchema),
  contextBreakdown: ContextBreakdownSchema,
  rules: AgentRuleSectionSchema,
  runbooks: AgentRunbookSectionSchema,
  grantedHubTools: v.array(v.picklist(hubTools)),
});

export type AgentDetail = v.InferOutput<typeof AgentDetailSchema>;

// Just enough of an agent to name it, as in "this rule is used by these agents".
export const AgentSummarySchema = v.pick(AgentSchema, ['id', 'name']);

export type AgentSummary = v.InferOutput<typeof AgentSummarySchema>;

export type AgentCreationAttributes = Optional<
  AgentAttributes,
  | 'id'
  | 'tools'
  | 'definitionTokens'
  | 'toolsTokens'
  | 'defaultWatch'
  | 'boardScope'
  | 'verifierLens'
  | 'boardAdmin'
  | 'createdAt'
  | 'updatedAt'
>;
