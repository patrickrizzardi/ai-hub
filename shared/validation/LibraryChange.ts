import * as v from 'valibot';
import { claudeEffort, claudeModel, withoutRetiredTools } from './Claude';
import { OrgEditsSchema, OrgShapeSchema } from './Org';
import { boardScopes, watchKinds } from './Board';
import { RoleDeleteImpactSchema } from './RoleImpact';
import { GithubUrlSchema } from './Project';
import { RuleTriggerSchema } from './Rule';
import { objectMessage } from './Secret';
import { LevelSchema, SshUntilSchema, sshAccessKinds } from './SshAccess';
import type { SshAccessLevel, SshUntil } from './SshAccess';
import type { TextEdit } from './TextEdit';

/*
 * A library change request (libraryChanges, migrations 50, 51, 53, 56 and 57; server/modules/library/
 * changes.ts): an agent holding write_agent, write_rule, write_runbook or write_role proposes a new
 * agent, rule, runbook or role, or a change to one, and an agent holding delete_agent, delete_rule,
 * delete_runbook or delete_role proposes deleting one; nothing is applied until the owner approves
 * it. A role has only a name, so its change is a create or a rename; who holds a role is set from
 * the other side (roleIds on an agent, a rule or a runbook). An agent holding write_project proposes
 * a new one-line description for one of the owner's projects and nothing else: a project request is
 * only ever an update (libraryChanges_project_update_only), its name rides along unchanged so the
 * owner sees which project it is, and where a project lives stays the owner's alone. A rename of
 * the project since makes the request stale, as any change to the item does. An agent holding
 * write_org proposes several edits to the owner's org chart as one request, applied whole or not at
 * all (docs/org-write-design.md); its target is the chart, named by its owner's id, and any change
 * to the chart's seats or lines since makes it stale. An agent's git tools ask for a git action the
 * same way (kind git, GitChangeFieldsSchema below): a push, a pull request opened or merged, an issue
 * opened, or a worktree with unsaved work removed, which runs only when the owner approves it. The owner decides
 * from the Inbox, where the request is shown as a diff of `base` (the item's fields when it was proposed)
 * against `proposed` (every field the item will have once applied).
 *
 * The owner sees one card per item, and never has to turn a request down because something moved
 * under it (server/modules/library/changeFold.ts, changePropose.ts, changes.ts):
 *  - A proposal for an item that already has a pending request (same kind and targetId and
 *    operation; for a create, same kind and requested name), from any agent, is folded into that
 *    card by a three-way merge: the card's `base` becomes the item as it is then, `proposed` the
 *    merge of the card's changes and the new ones, and `authors` gains the proposer with its
 *    reason. Fields and lines of text one side changed are taken; lists (tools, roles, rules)
 *    merge their adds and removes; the same field or lines changed differently is a clash, which
 *    the proposing agent is refused with the card's version to write on top of (`onPending`). An
 *    agent that wrote all of the card replaces its own values instead. A pending delete and a
 *    pending update of one item stay two cards; two deletes fold. The org chart folds by appending
 *    the new edits after the card's. Git actions, SSH access requests and toolchain requests are
 *    not folded: a new one from the same agent replaces its pending one (status `replaced`,
 *    `replacedById` the newer).
 *  - An approval reapplies the card onto the item as it is now and applies it when that is clean
 *    (the row then records the item before as `base` and what it became as `proposed`), so an edit
 *    by the owner or another approval since the proposal does not stop it. When it cannot be
 *    reapplied (the same field changed differently, a name another item took, an org edit the chart
 *    no longer takes, an item deleted) the approval is answered 200 with the card unchanged but for
 *    `clash`: the card stays one card, the hub messages every author's session to write it again
 *    (the write lands on this card and clears the clash), and the card reads "being updated". A
 *    card whose clash is not `redoable` (its item is gone), or none of whose authors could be
 *    messaged (`beingUpdatedBy` empty), can only be dismissed with reject.
 *  - Detail's `blocker` previews, while a card waits, why an approval would not apply it now.
 *
 * The write tools' replies and refusals are in claude/tools/writeLibrary.ts. The routes, all
 * scoped to the signed-in user (another user's request answers 404 like a missing one):
 *   GET  /api/v1/library-changes?status=pending|decided|all   LibraryChangeEntry[], by revisedAt, newest first; a held card (`held`, migration 185, until release_library_change; every write re-holds) is not listed, answers 404 on its detail and 409 on approve and reject;
 *        status defaults to pending, decided is approved, rejected, replaced and withdrawn together;
 *        a request that waits only in its asking session's chat (inChat) is not listed
 *   GET  /api/v1/library-changes/:id                          LibraryChangeDetail
 *   POST /api/v1/library-changes/:id/opened                   LibraryChangeEntry: the owner opened the card, so
 *        `updated` is false until it is written to again; answers 404 for a request that is not the owner's
 *   POST /api/v1/library-changes/:id/approve  { until?, revision? }  LibraryChangeDetail; 409
 *        when the request is decided or replaced already, was written to since the `revision`
 *        (its authors.length) the owner read, already has a `clash`, is a git, SSH access or
 *        toolchain request its kind refuses now (stale), or the apply failed (applyError is then set
 *        on the row and it stays pending). A card that cannot be reapplied onto the item is answered
 *        200 with the pending card and its `clash` set, not 409. The body may be left out (grants
 *        what was asked). `until` (LibraryChangeApproveSchema) is for an SSH access request: it
 *        grants the access for that time instead of the one asked for, and is judged as the Tools
 *        tab's timer is: 400 for a bad value, 404 for a card or plan that is not the owner's own, 409
 *        for one already done or cancelled. On any other kind it answers 409.
 *   POST /api/v1/library-changes/:id/reject  { note? }        LibraryChangeDetail; 409 when decided;
 *        on a card with a clash it is the dismissal of a card nobody can redo
 *   POST /api/v1/library-changes/:id/restore                  LibraryChangeDetail: a withdrawn SSH
 *        access request is pending again (the owner's Undo); 409 unless it is withdrawn, while the
 *        agent may not ask, SSH is off or the user has no server, or while the agent has a newer
 *        request waiting; 409 for any other kind (a Library change an agent withdrew stays withdrawn)
 *   An SSH access request (kind sshAccess; the tool ssh_access_request) is withdrawn, not decided,
 *   when the owner switches asking off for its agent or SSH off (SshAccess.ts): status withdrawn,
 *   decidedAt set, decisionNote the reason. GET /api/v1/sessions/:id/ssh-access-requests answers a
 *   session's requests whole, oldest first (LibraryChangeDetail[], 404 for another user's session).
 *
 * A toolchain request (kind toolchain; the tool toolchain_request, ToolchainRequestChangeFieldsSchema
 * below) asks the owner to attach one allowed toolchain version to the asking session's project.
 * It waits in the Inbox only (never in a chat), an agent has one waiting at a time (a new one
 * replaces it), and approving it writes the project's pick (Toolchains.ts) in the approval's
 * transaction; the approval is refused, leaving it pending, while the toolchain is off, the version
 * is no longer allowed or the project is gone. The agent is told the decision by a hub message.
 *
 * An agent lists, reads and withdraws its own requests of the kinds above, git, SSH access and
 * toolchain requests excepted, with list_library_changes, read_library_change and withdraw_library_change
 * (server/modules/library/ownChanges.ts): "its own" is a card the agent wrote to. A withdrawn one is
 * status withdrawn, decidedAt set, decisionNote "Withdrawn by the agent that proposed it.", and the
 * owner can no longer approve it; a card that holds another agent's work cannot be withdrawn.
 *
 * A request created by an agent's tool call, folded into, sent back, replaced by a newer one, or
 * decided or given an applyError from another client, reaches the owner's open clients as a
 * rowUpdated message of kind libraryChange carrying the LibraryChangeEntry (RowUpdated.ts; a
 * replacement pushes both rows); a client showing the detail reloads it on that message. Times
 * are ISO text, as they arrive in JSON.
 */

export const libraryChangeKinds = [
  'agent',
  'rule',
  'runbook',
  'role',
  'project',
  'org',
  'git',
  'sshAccess',
  'toolchain',
] as const;
export const libraryChangeOperations = ['create', 'update', 'delete'] as const;
export const libraryChangeStatuses = [
  'pending',
  'approved',
  'rejected',
  'replaced',
  'withdrawn',
] as const;

export type LibraryChangeKind = (typeof libraryChangeKinds)[number];
// The kinds a delete tool may propose removing; a project and the org chart never are by request,
// and a git action, an SSH access request or a toolchain request is never deleted, only approved or
// rejected.
export type LibraryDeletableKind = Exclude<
  LibraryChangeKind,
  'project' | 'org' | 'git' | 'sshAccess' | 'toolchain'
>;
export type LibraryChangeOperation = (typeof libraryChangeOperations)[number];
export type LibraryChangeStatus = (typeof libraryChangeStatuses)[number];

// The fields of an item a change shows and sets: what the item's REST update takes, as it is stored.
export const AgentChangeFieldsSchema = v.object({
  name: v.string(),
  description: v.nullable(v.string()),
  definition: v.string(),
  defaultModel: v.enum(claudeModel),
  defaultEffort: v.enum(claudeEffort),
  tools: v.array(v.string()),
  roleIds: v.array(v.number()),
  ruleIds: v.array(v.number()),
  runbookIds: v.array(v.number()),
  projectIds: v.array(v.number()),
  mcpServerIds: v.array(v.number()),
  excludedRuleIds: v.array(v.number()),
  excludedRunbookIds: v.array(v.number()),
  defaultWatch: v.picklist(watchKinds),
  boardScope: v.picklist(boardScopes),
});

export const RuleChangeFieldsSchema = v.object({
  name: v.string(),
  description: v.string(),
  content: v.string(),
  trigger: RuleTriggerSchema,
  roleIds: v.array(v.number()),
  // the project it belongs to, null for a global rule (LibraryItem.ts ItemProjectSchema); absent
  // only on a request filed before items had projects, which was about a global rule
  projectId: v.optional(v.nullable(v.number())),
});

export const RunbookChangeFieldsSchema = v.object({
  name: v.string(),
  description: v.string(),
  content: v.string(),
  roleIds: v.array(v.number()),
  // as on a rule's
  projectId: v.optional(v.nullable(v.number())),
});

export type AgentChangeFields = v.InferOutput<typeof AgentChangeFieldsSchema>;
export type RuleChangeFields = v.InferOutput<typeof RuleChangeFieldsSchema>;
// A role's one field; it is checked with the role's own REST schema (Role.ts RoleInputSchema).
export const RoleChangeFieldsSchema = v.object({
  name: v.string(),
});

/*
 * A project as a change shows it: its name, which a request never changes and which tells the owner
 * which project it is, and its one-line description, the one field write_project sets. Checked with
 * the project's own REST update schema (Project.ts ProjectUpdateSchema).
 */
export const ProjectChangeFieldsSchema = v.object({
  name: v.string(),
  description: v.string(),
});

export type RunbookChangeFields = v.InferOutput<typeof RunbookChangeFieldsSchema>;
export type RoleChangeFields = v.InferOutput<typeof RoleChangeFieldsSchema>;
export type ProjectChangeFields = v.InferOutput<typeof ProjectChangeFieldsSchema>;

// The label every org request carries as its name, for the list and the decision message.
export const ORG_CHART_NAME = 'Org chart';

/*
 * The org chart as a change shows it: its shape by agent id (Org.ts OrgShape) under the label
 * "Org chart". `base` and `current` are that; `proposed` is the shape after the edits, with the
 * edits themselves, in order.
 */
export const OrgChartFieldsSchema = v.object({ name: v.string(), ...OrgShapeSchema.entries });

export const OrgProposedFieldsSchema = v.object({
  ...OrgChartFieldsSchema.entries,
  edits: OrgEditsSchema,
});

export type OrgChartFields = v.InferOutput<typeof OrgChartFieldsSchema>;
export type OrgProposedFields = v.InferOutput<typeof OrgProposedFieldsSchema>;

/*
 * A git action an agent's tool asked for that waits for the owner (server/modules/worktrees/
 * gated.ts; migration 71): pushing its branch, opening or merging its pull request, opening an
 * issue, removing a worktree that holds uncommitted or unpushed work, (localMerge) merging its
 * branch into the default branch of a project with no GitHub repository, `base` naming that branch,
 * (workflowDispatch) starting the workflow `workflow` on `branch` with `inputs`,
 * or (attachGithub) giving such a project the GitHub repository `githubUrl` names, which always
 * waits for the owner, whatever the project's approval switches. A push with `base` set (a project
 * whose GitHub repository was still empty) publishes that branch first, and always waits too
 * (Project.ts gitWaitOf). Whether any other action waits is the project's switch for it
 * (projects.gitApprovals). It is only ever a create
 * (libraryChanges_git_create_only): nothing exists until it is approved, and approving runs it.
 * `name` is the action in one line, which is also what a newer request for the same action replaces
 * an older one by; `detail` says what approving does, in words; `content` is the body of the pull
 * request or issue it opens. `commit` is the branch's commit when it was asked for: an approval
 * refuses, leaving it pending, once the branch has moved on. Once approved, the request's targetId
 * is the pull request or issue number it opened or merged, or the worktree's id for a push, a
 * removal or a local merge.
 */
export const gitActions = [
  'push',
  'prCreate',
  'prMerge',
  'issueCreate',
  'worktreeRemove',
  'localMerge',
  'attachGithub',
  'workflowDispatch',
] as const;

export type GitAction = (typeof gitActions)[number];

export const gitMergeMethods = ['merge', 'squash', 'rebase'] as const;

export type GitMergeMethod = (typeof gitMergeMethods)[number];

export const GitChangeFieldsSchema = v.object({
  name: v.string(),
  action: v.picklist(gitActions),
  project: v.string(),
  projectId: v.number(),
  // the worktree it acts on; null for an issue
  worktreeId: v.nullable(v.number()),
  branch: v.nullable(v.string()),
  commit: v.nullable(v.string()),
  // a pull request's base branch
  base: v.nullable(v.string()),
  title: v.nullable(v.string()),
  content: v.nullable(v.string()),
  // pr_merge: how, and whether the pull request's branch on GitHub goes with it
  method: v.nullable(v.picklist(gitMergeMethods)),
  deleteBranch: v.nullable(v.boolean()),
  prNumber: v.nullable(v.number()),
  // pr_create
  draft: v.nullable(v.boolean()),
  // issue_create
  labels: v.array(v.string()),
  detail: v.string(),
  // the session that asked: the worktree must still be its own when the action runs
  sessionId: v.optional(v.nullable(v.string())),
  // a key of the request's own, written into what it creates on GitHub (an issue's body), so a
  // retry finds what an earlier attempt made instead of making it twice
  key: v.optional(v.string()),
  // worktreeRemove: a fingerprint of what removing it would throw away when it was asked; an
  // approval removes it only while that is still exactly what it holds
  lossToken: v.optional(v.string()),
  // attachGithub: the repository asked for, in its stored form
  githubUrl: v.optional(GithubUrlSchema),
  // workflowDispatch: the workflow (a file name such as deploy.yml, or its id) and its inputs; the
  // branch to run it on is `branch`
  workflow: v.optional(v.string()),
  inputs: v.optional(v.record(v.string(), v.string())),
});

export type GitChangeFields = v.InferOutput<typeof GitChangeFieldsSchema>;

/*
 * An agent's request for SSH access (server/modules/hostAccess/sshRequestSpec.ts; migration 106;
 * the tool is ssh_access_request). It is only ever a create: approving it writes the agent's SSH
 * access layer (SshAccess.ts) at `level`, for `until` (hours counted from the approval, no limit, or
 * until a board card or plan is done or cancelled; approval checks the card or plan is the user's own and
 * still open), and the
 * request's targetId is then the layer's id. `name` is the request in one line ("SSH access for 4
 * hours"). `atRequest` is the agent's standing access when it asked; the same shape is the detail's
 * `current` while the request is pending, the standing access now.
 *
 * SshAccessStanding: `effective` is the access the agent has (the live layer, else the live base,
 * else kind null for none) and `base` the live base under it (kind null for none), which is what
 * the agent returns to when a layer ends. expiresAt is ISO text, null for no time limit or no access.
 */
export const SshAccessSnapshotSchema = v.object({
  kind: v.nullable(v.picklist(sshAccessKinds)),
  expiresAt: v.nullable(v.string()),
  // how long that access lasts and its level (SshAccess.ts); null with kind null (no access). A
  // request stored before they were kept has them recovered from the grant it saw (migration 111);
  // null beside a kind means that grant is gone, and expiresAt (null: not hours) is all that is known
  until: v.nullable(SshUntilSchema),
  level: v.nullable(LevelSchema),
});
export type SshAccessSnapshot = v.InferOutput<typeof SshAccessSnapshotSchema>;

export const SshAccessStandingSchema = v.object({
  effective: SshAccessSnapshotSchema,
  base: SshAccessSnapshotSchema,
});
export type SshAccessStanding = v.InferOutput<typeof SshAccessStandingSchema>;

export const SshAccessChangeFieldsSchema = v.object({
  name: v.string(),
  agentId: v.number(),
  agentName: v.string(),
  // how long the layer lasts: SshAccess.ts SshUntil
  until: SshUntilSchema,
  // The hours of an `until` of hours, null for every other kind. Kept only until the client reads
  // `until` (its request card still reads this); the client update of the same pull request removes
  // it. A stored request holds both, written together.
  hours: v.nullable(v.number()),
  // what the layer gives: observe (ssh_probe only) or admin (ssh too)
  level: LevelSchema,
  // Set when the owner approved it for a different time than `until` (the approval's own `until`,
  // POST /library-changes/:id/approve): the layer lasts this long. Absent while it waits, and when it
  // was approved as asked (or approved before the owner could change it).
  grantedUntil: v.optional(SshUntilSchema),
  atRequest: SshAccessStandingSchema,
  // until when the asking call waits for the owner in the chat (ISO), then the request is the
  // Inbox's alone; null for a session no one talks to directly, whose request goes to the Inbox at once
  chatUntil: v.nullable(v.string()),
});

export type SshAccessChangeFields = v.InferOutput<typeof SshAccessChangeFieldsSchema>;

/*
 * An agent's request for a toolchain (server/modules/toolchains/toolchainRequestSpec.ts; migration
 * 133; the tool is toolchain_request). It is only ever a create: approving it attaches one allowed
 * version of one toolchain to the agent's project (the project's pick, Toolchains.ts), and the
 * request's targetId is then the project's id. `name` is the request in one line ("Rust 1.98.1 for
 * project Foo"); `projectId` is the agent's session's project when it asked, never one the agent
 * names.
 */
export const ToolchainRequestChangeFieldsSchema = v.object({
  name: v.string(),
  agentId: v.number(),
  agentName: v.string(),
  projectId: v.number(),
  projectName: v.string(),
  // the catalog key ("rust"), its label ("Rust") and the version, in its canonical form
  toolchain: v.string(),
  toolchainLabel: v.string(),
  version: v.string(),
});

export type ToolchainRequestChangeFields = v.InferOutput<typeof ToolchainRequestChangeFieldsSchema>;

// The fields of a stored change as they are read: an agent's tool list without the hub tools that
// were retired since the change was made (Claude.ts retiredHubTools), and no MCP servers for an
// agent change filed before agents had them. The stored row is not touched.
export const readableChangeFields = <T>(fields: T): T =>
  typeof fields === 'object' && fields !== null && 'tools' in fields && Array.isArray(fields.tools)
    ? {
        mcpServerIds: [],
        ...fields,
        tools: withoutRetiredTools(fields.tools as Array<string>),
      }
    : fields;

export type LibraryChangeFields =
  | AgentChangeFields
  | RuleChangeFields
  | RunbookChangeFields
  | RoleChangeFields
  | ProjectChangeFields
  | OrgChartFields
  | OrgProposedFields
  | GitChangeFields
  | SshAccessChangeFields
  | ToolchainRequestChangeFields;

/*
 * One request as the list shows it. targetId is the item changed; a create has none until it is
 * approved, then the item it made. targetName is the item's name when the change was proposed, or
 * for a create the name it asks for. The proposer's agent and session are null once deleted.
 * changedFields names the fields `proposed` sets differently from `base`, in field order; for a
 * create, every field. decisionNote is the owner's note on a rejection; applyError why the last
 * approval could not be applied, null otherwise. replacedById is the request that replaced this
 * one (status replaced), null otherwise.
 */
export const LibraryChangeAuthorSchema = v.object({
  agentId: v.nullable(v.number()),
  agentName: v.nullable(v.string()),
  sessionId: v.nullable(v.string()),
  reason: v.string(),
  createdAt: v.string(),
  // true once the hub sent this author's session the card back to redo (LibraryChangeClashSchema)
  asked: v.boolean(),
});

export type LibraryChangeAuthor = v.InferOutput<typeof LibraryChangeAuthorSchema>;

/*
 * Why a pending card cannot be approved: an approval (or a later proposal) found the item changed
 * under it in a way its changes cannot be reapplied to. `text` says what clashed. `redoable` is
 * false when no one can redo it (the item is gone). `beingUpdatedBy` names the authors the hub has
 * sent the card back to: while it is not empty the card reads "being updated by ..." and offers no
 * Approve; when it is empty the card can only be dismissed (rejected). The card stays one card:
 * the author's next write for the item lands on it and clears the clash.
 */
export const LibraryChangeClashSchema = v.object({
  text: v.string(),
  since: v.string(),
  redoable: v.boolean(),
  beingUpdatedBy: v.array(v.string()),
});

export type LibraryChangeClash = v.InferOutput<typeof LibraryChangeClashSchema>;

export const LibraryChangeEntrySchema = v.object({
  id: v.number(),
  kind: v.picklist(libraryChangeKinds),
  operation: v.picklist(libraryChangeOperations),
  targetId: v.nullable(v.number()),
  targetName: v.string(),
  proposerAgentId: v.nullable(v.number()),
  proposerAgentName: v.nullable(v.string()),
  proposerSessionId: v.nullable(v.string()),
  reason: v.string(),
  status: v.picklist(libraryChangeStatuses),
  changedFields: v.array(v.string()),
  decisionNote: v.nullable(v.string()),
  applyError: v.nullable(v.string()),
  createdAt: v.string(),
  // when the card was last written to: createdAt until an agent writes to it again; the Inbox sorts by it
  revisedAt: v.string(),
  // true while the card was written to after it was filed and the owner has not opened it since
  updated: v.boolean(),
  decidedAt: v.nullable(v.string()),
  replacedById: v.nullable(v.number()),
  // true while the request waits only in the chat of the session that asked (an SSH access request
  // whose call waits for the owner's answer); the Inbox list does not carry it, a push of it is not
  // for the Inbox
  inChat: v.boolean(),
  held: v.boolean(),
  // every contribution to the card, oldest first (a card several agents wrote to shows each one's
  // reason); proposerAgentId, proposerAgentName, proposerSessionId and reason are the latest one's
  authors: v.array(LibraryChangeAuthorSchema),
  // null while the card can be approved; see LibraryChangeClashSchema
  clash: v.nullable(LibraryChangeClashSchema),
});

export type LibraryChangeEntry = v.InferOutput<typeof LibraryChangeEntrySchema>;

/*
 * What approving a delete takes away, worked out when the request is read and never stored, the
 * same answers the Library's own delete confirms give: for an agent whether it is in a live session
 * (its roles and attachments go with it; the sessions it ran keep their history); for a rule or a
 * runbook how many agents get it and will lose it; for a role, per agent, the rules and runbooks it
 * would stop getting (RoleImpact.ts). Null on a request that is not a delete, and once the item is
 * gone.
 */
export const LibraryDeleteImpactSchema = v.variant('kind', [
  v.object({ kind: v.literal('agent'), live: v.boolean() }),
  v.object({ kind: v.literal('rule'), agentCount: v.number() }),
  v.object({ kind: v.literal('runbook'), agentCount: v.number() }),
  v.object({ kind: v.literal('role'), ...RoleDeleteImpactSchema.entries }),
]);

export type LibraryDeleteImpact = v.InferOutput<typeof LibraryDeleteImpactSchema>;

/*
 * One request whole: the entry, `base` (null for a create), `proposed`, and `current`, the item's
 * fields now (null for a create not applied, or an item deleted since). For a delete, `base` and
 * `proposed` are both the item as it was when the delete was proposed: nothing is proposed for it
 * but its removal. `stale` is true only for a pending request an approval would refuse for what
 * changed under it: an update or a delete whose item differs from `base` or is gone, or a create
 * whose name the owner now uses for another item. `impact` is LibraryDeleteImpact's.
 */
export const LibraryChangeDetailSchema = v.variant('kind', [
  v.object({
    ...LibraryChangeEntrySchema.entries,
    kind: v.literal('agent'),
    base: v.nullable(AgentChangeFieldsSchema),
    proposed: AgentChangeFieldsSchema,
    current: v.nullable(AgentChangeFieldsSchema),
    stale: v.boolean(),
    blocker: v.nullable(v.string()),
    impact: v.nullable(LibraryDeleteImpactSchema),
  }),
  v.object({
    ...LibraryChangeEntrySchema.entries,
    kind: v.literal('rule'),
    base: v.nullable(RuleChangeFieldsSchema),
    proposed: RuleChangeFieldsSchema,
    current: v.nullable(RuleChangeFieldsSchema),
    stale: v.boolean(),
    blocker: v.nullable(v.string()),
    impact: v.nullable(LibraryDeleteImpactSchema),
  }),
  v.object({
    ...LibraryChangeEntrySchema.entries,
    kind: v.literal('runbook'),
    base: v.nullable(RunbookChangeFieldsSchema),
    proposed: RunbookChangeFieldsSchema,
    current: v.nullable(RunbookChangeFieldsSchema),
    stale: v.boolean(),
    blocker: v.nullable(v.string()),
    impact: v.nullable(LibraryDeleteImpactSchema),
  }),
  v.object({
    ...LibraryChangeEntrySchema.entries,
    kind: v.literal('role'),
    base: v.nullable(RoleChangeFieldsSchema),
    proposed: RoleChangeFieldsSchema,
    current: v.nullable(RoleChangeFieldsSchema),
    stale: v.boolean(),
    blocker: v.nullable(v.string()),
    impact: v.nullable(LibraryDeleteImpactSchema),
  }),
  v.object({
    ...LibraryChangeEntrySchema.entries,
    kind: v.literal('project'),
    base: v.nullable(ProjectChangeFieldsSchema),
    proposed: ProjectChangeFieldsSchema,
    current: v.nullable(ProjectChangeFieldsSchema),
    stale: v.boolean(),
    blocker: v.nullable(v.string()),
    impact: v.nullable(LibraryDeleteImpactSchema),
  }),
  v.object({
    ...LibraryChangeEntrySchema.entries,
    kind: v.literal('org'),
    base: v.nullable(OrgChartFieldsSchema),
    proposed: OrgProposedFieldsSchema,
    current: v.nullable(OrgChartFieldsSchema),
    stale: v.boolean(),
    blocker: v.nullable(v.string()),
    impact: v.nullable(LibraryDeleteImpactSchema),
  }),
  v.object({
    ...LibraryChangeEntrySchema.entries,
    kind: v.literal('git'),
    base: v.null(),
    proposed: GitChangeFieldsSchema,
    current: v.null(),
    stale: v.boolean(),
    blocker: v.nullable(v.string()),
    impact: v.null(),
  }),
  // `current` is the agent's standing access now while the request is pending, null once decided;
  // `stale` is true while approving would be refused (the agent is gone or may not ask, SSH is
  // switched off, or the user has no servers)
  v.object({
    ...LibraryChangeEntrySchema.entries,
    kind: v.literal('sshAccess'),
    base: v.null(),
    proposed: SshAccessChangeFieldsSchema,
    current: v.nullable(SshAccessStandingSchema),
    stale: v.boolean(),
    blocker: v.nullable(v.string()),
    impact: v.null(),
  }),
  // `stale` is true while approving would be refused (the agent or project is gone, the toolchain
  // is switched off, the version is no longer allowed, or the project has it attached already)
  v.object({
    ...LibraryChangeEntrySchema.entries,
    kind: v.literal('toolchain'),
    base: v.null(),
    proposed: ToolchainRequestChangeFieldsSchema,
    current: v.null(),
    stale: v.boolean(),
    blocker: v.nullable(v.string()),
    impact: v.null(),
  }),
]);

export type LibraryChangeDetail = v.InferOutput<typeof LibraryChangeDetailSchema>;

// The kinds read_library_change finds by item: those with an item id of their own (not org).
export const itemChangeKinds = ['agent', 'rule', 'runbook', 'role', 'project'] as const;
export type ItemChangeKind = (typeof itemChangeKinds)[number];
// What read_library_change reads: one change by its number, or every change waiting for an item.
export type ChangeTarget = { changeId: number } | { kind: ItemChangeKind; itemId: number };

export const libraryChangeListStatuses = ['pending', 'decided', 'all'] as const;
export type LibraryChangeListStatus = (typeof libraryChangeListStatuses)[number];

export const LibraryChangeQuerySchema = v.object({
  status: v.optional(
    v.picklist(libraryChangeListStatuses, 'status must be pending, decided or all'),
    'pending',
  ),
});

export const NOTE_MAX_LENGTH = 2000;

// The body of POST /library-changes/:id/approve, which may be left out. `until` is taken from an SSH
// access request only: the access is granted for it instead of what the agent asked. It is judged as
// a request's is (SshUntilSchema; a card or plan must be the owner's own and open). `revision` is the
// card as the owner read it, its `authors.length`: every write to a card adds an author, so a card
// written to since (a fold, a redo) has more, and the approval is refused (409) rather than applying
// what the owner never saw. Left out, the card is approved as it is.
export const LibraryChangeApproveSchema = v.strictObject(
  {
    until: v.optional(SshUntilSchema),
    revision: v.optional(
      v.pipe(
        v.number('revision must be a number'),
        v.integer('revision must be a whole number'),
        v.minValue(0, 'revision must be 0 or more'),
      ),
    ),
  },
  objectMessage,
);
export type LibraryChangeApproval = v.InferOutput<typeof LibraryChangeApproveSchema>;

// The owner's reason for a rejection; empty or only whitespace is no note.
export const LibraryChangeRejectSchema = v.object({
  note: v.optional(
    v.pipe(
      v.string(),
      v.trim(),
      v.maxLength(NOTE_MAX_LENGTH, `note must be at most ${NOTE_MAX_LENGTH} characters`),
    ),
  ),
});

// Why an agent proposes the change, shown to the owner beside the diff.
export const LibraryChangeReasonSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1, 'reason must say why you propose the change'),
  v.maxLength(NOTE_MAX_LENGTH, `reason must be at most ${NOTE_MAX_LENGTH} characters`),
);

// Fields a proposal gives; each one left out keeps the item's value, or for a create the default
// the item's REST create takes.
type Given<T> = { [K in keyof T]?: T[K] | undefined };

/*
 * What a write tool hands the hub (server/modules/claude/tools/writeLibrary.ts): the item, by id
 * for an update and null for a create, why, and the fields it sets. A rule's trigger arrives as its
 * kind with the globs beside it. roleIds, on every kind but a role or a project, is the whole list of
 * the owner's roles the item has after the change; left out it keeps the item's roles, or for a
 * create gives it none. A rule's or runbook's projectId left out keeps its project, or for a create
 * makes it global; null makes it global. A project is always an update by id, and its description is all it gives.
 */
export type LibraryChangeProposal = {
  targetId: number | null;
  reason: string;
  // the pending change the agent has read and writes on top of (its clashing fields are replaced by
  // the ones given); only the pending card of the same item is accepted
  onPending?: number | undefined;
  // exact-text edits of the item's long text (an agent's definition, a rule's or runbook's content)
  // instead of the whole text; `version` is the hash of the text they were written against
  // (library/itemEdits.ts). Resolved into the whole text before anything else reads the proposal.
  textEdits?:
    | {
        version: string;
        edits: ReadonlyArray<Omit<TextEdit, 'replaceAll'> & { replaceAll?: boolean | undefined }>;
      }
    | undefined;
} & (
  | { kind: 'agent'; fields: Given<AgentChangeFields> }
  | {
      kind: 'rule';
      fields: Given<Omit<RuleChangeFields, 'trigger'>> & {
        trigger?: RuleChangeFields['trigger']['by'] | undefined;
        globs?: Array<string> | undefined;
      };
    }
  | { kind: 'runbook'; fields: Given<RunbookChangeFields> }
  | { kind: 'role'; fields: Given<RoleChangeFields> }
  | { kind: 'project'; targetId: number; fields: Pick<ProjectChangeFields, 'description'> }
  // the chart is the user's own: proposeChange targets it by the user's id
  | { kind: 'org'; targetId: null; fields: Pick<OrgProposedFields, 'edits'> }
  // a git action, whole, as the hub's git tools build it (worktrees/gated.ts)
  | { kind: 'git'; targetId: null; fields: GitChangeFields }
  // an SSH access request: the agent and how long; the hub fills in the rest
  | {
      kind: 'sshAccess';
      targetId: null;
      fields: {
        agentId: number;
        until: SshUntil;
        level: SshAccessLevel;
        chatUntil: string | null;
      };
    }
  // a toolchain request: the agent and the toolchain version; the hub reads its session's project
  // and fills in the rest
  | {
      kind: 'toolchain';
      targetId: null;
      fields: { agentId: number; projectId: number; toolchain: string; version: string };
    }
);

// What a library write tool may propose: everything but a git action, an SSH access request and a
// toolchain request, which only their own tools ask for.
export type LibraryToolProposal = Exclude<
  LibraryChangeProposal,
  { kind: 'git' } | { kind: 'sshAccess' } | { kind: 'toolchain' }
>;

/*
 * What a delete tool hands the hub (server/modules/claude/tools/deleteLibrary.ts): the item, by id,
 * and why. Nothing is deleted until the owner approves.
 */
export interface LibraryDeleteProposal {
  kind: LibraryDeletableKind;
  targetId: number;
  reason: string;
}

export interface LibraryChangeAttributes {
  id: number;
  userId: number;
  proposerSessionId: string | null;
  proposerAgentId: number | null;
  kind: LibraryChangeKind;
  operation: LibraryChangeOperation;
  targetId: number | null;
  base: LibraryChangeFields | null;
  proposed: LibraryChangeFields;
  changedFields: Array<string>;
  reason: string;
  status: LibraryChangeStatus;
  decisionNote: string | null;
  applyError: string | null;
  createdAt: Date;
  decidedAt: Date | null;
  replacedById: number | null;
  inChat: boolean;
  held: boolean;
  clash: { text: string; since: string; redoable: boolean } | null;
  openedAt: Date | null;
}
