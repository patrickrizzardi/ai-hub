import * as v from 'valibot';
import { AccountViewSchema } from './Account';
import { AgentListViewSchema } from './Agent';
import { ArtifactSchema } from './Artifact';
import { BackupViewSchema } from './Backup';
import {
  BoardPlanViewSchema,
  TaskTodoRemovedSchema,
  TaskTodoViewSchema,
  TaskViewSchema,
} from './Board';
import { EditorViewSchema } from './Editor';
import { HostCommandOutputChunkSchema, HostCommandViewSchema } from './HostCommand';
import { HubSuggestionViewSchema } from './HubSuggestion';
import { LessonViewSchema } from './Lesson';
import { LessonReviewPlanSchema } from './LessonReview';
import { LibraryChangeEntrySchema } from './LibraryChange';
import { NoteViewSchema } from './Note';
import { NoteCleanupViewSchema } from './NoteCleanup';
import { OrgChartViewSchema } from './Org';
import { PauseAllStateSchema } from './PauseAll';
import { PlanLimitsSchema } from './PlanLimits';
import { ProjectSchema } from './Project';
import { PullPushSchema, PullVerdictPushSchema } from './PullList';
import { RoleSchema } from './Role';
import { RuleViewSchema } from './Rule';
import { RunbookViewSchema } from './Runbook';
import { SecretViewSchema } from './Secret';
import { McpServerViewSchema } from './McpServer';
import { ServerViewSchema } from './Server';
import { AttachmentViewSchema } from './ServiceAttachment';
import {
  ServiceInstanceViewSchema,
  ServiceSettingsViewSchema,
  ServicesViewSchema,
} from './Services';
import { SshAccessViewSchema } from './SshAccess';
import { SessionTreeEntrySchema } from './Session';
import {
  ScheduledJobRemovedSchema,
  ScheduledJobViewSchema,
  ScheduledRunDetailSchema,
} from './Scheduler';
import { ReactionViewSchema } from './Reaction';
import { SessionQuestionViewSchema } from './SessionQuestion';
import { WalkthroughViewSchema } from './Walkthrough';
import { ProjectToolchainsViewSchema, ToolchainViewSchema } from './Toolchains';
import { WorktreePublishViewSchema, WorktreeViewSchema } from './Worktree';

/*
 * `rowUpdated`: a library row or a session changed on the server after the response that saved it, sent on the
 * user's socket (not tied to a session). It is how a token count measured seconds after a save
 * reaches the client, how a project's clone, which runs after the request that created it,
 * reports its end, and how an agent's library change request reaches the Inbox. `kind` names the resource and `row` is the whole row as the matching REST
 * answer returns it (an agent's list shape, with its status, without the detail's breakdown and groups), for the
 * client to swap into its state. Dates are ISO strings on the wire, as in the REST answers.
 *
 * Kind `worktreePublish`: an owner worktree's standing against GitHub (Worktree.ts
 * WorktreePublishView, the row GET /api/v1/worktrees/:id/publish answers with), to its owner,
 * whenever that answer would be different: its HEAD moved (a commit, a checkout), GitHub's copy of
 * its branch or its base branch moved (a push, a fetch), a pull request was recorded for it, or its
 * project's GitHub repository changed. The first message for a worktree is its standing when the
 * hub first read it, and the same standing is never sent twice in a row. A commit changes this
 * standing but not the worktreeLive diff, so this is the message that carries it.
 */
export const RowUpdatedMessageSchema = v.variant('kind', [
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('agent'), row: AgentListViewSchema }),
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('rule'), row: RuleViewSchema }),
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('runbook'), row: RunbookViewSchema }),
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('role'), row: RoleSchema }),
  // an agent note written, archived, restored or measured (Note.ts NoteView, the row
  // GET /api/v1/notes/:id answers with), to its owner
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('note'), row: NoteViewSchema }),
  // a notes cleanup proposal (NoteCleanup.ts NoteCleanupView, the row GET /api/v1/note-cleanups/:id
  // answers with) an agent proposed, or the owner approved or rejected, or an approval refused; to
  // its owner
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('noteCleanup'),
    row: NoteCleanupViewSchema,
  }),
  // a scheduled job changed by the hub after a response (its next run moved, a run started or ended,
  // an overlap was skipped), ScheduledJobView as GET /api/v1/scheduled-jobs/:id answers
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('scheduledJob'),
    row: ScheduledJobViewSchema,
  }),
  // a scheduled job deleted: its id, for the client to drop (its runs stay in History)
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('scheduledJobRemoved'),
    row: ScheduledJobRemovedSchema,
  }),
  // a scheduled run that settled (it joined the Inbox when its inboxState is 'open') or was marked
  // read, ScheduledRunDetail as GET /api/v1/scheduled-runs/:id answers
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('scheduledRun'),
    row: ScheduledRunDetailSchema,
  }),
  // a project whose clone finished, or failed (status and failure say which)
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('project'), row: ProjectSchema }),
  // a session whose state or cost changed, `row` its tree entry (Session.ts SessionTreeEntry: its
  // view plus ownCostMicros and subtreeCostMicros), the same entry GET /api/v1/sessions/:id/tree
  // answers for that session. Sent when the session is created, a run of it opens or closes, it
  // starts or stops waiting, its mode changes, a question it asked is opened, answered or withdrawn,
  // it is paused or resumed (a repeat that changes nothing included), or a usage row is written for it or for any session below it (one row per session whose costs
  // moved, never the whole tree): never per tool call. The row is read after the write it reports,
  // so a closed run's row never shows idle beside the previous run's outcome, and the last row a
  // client receives for a session is never older than the last change.
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('session'),
    row: SessionTreeEntrySchema,
  }),
  // the plan's usage windows changed: a run reported figures other than the account's stored ones
  // (modules/claude/planLimits.ts), `row` the shape GET /api/v1/plan-limits answers with and
  // `accountId` the account they are for (this server always sends it)
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('planLimits'),
    row: PlanLimitsSchema,
    accountId: v.optional(v.number()),
  }),
  // a library change request (LibraryChange.ts) an agent proposed, or that was approved, rejected,
  // replaced by the same agent's newer one (one message for each of the two rows) or failed to
  // apply; `row` its list entry, the shape GET /api/v1/library-changes answers with, its times as
  // ISO text
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('libraryChange'),
    row: LibraryChangeEntrySchema,
  }),
  // a task board card (Board.ts TaskView, the row GET /api/v1/board returns for it) that a write
  // changed, including a card a move changed as a side effect: a parked card whose trigger fired,
  // a dependent card flagged
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('task'), row: TaskViewSchema }),
  // a todo on a card, added or changed (TaskTodoView)
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('taskTodo'), row: TaskTodoViewSchema }),
  // a todo deleted: the ids of the todo and its card, for the client to drop
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('taskTodoRemoved'),
    row: TaskTodoRemovedSchema,
  }),
  // a board plan created or changed (BoardPlanView)
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('boardPlan'),
    row: BoardPlanViewSchema,
  }),
  // a lesson recorded by an agent, or reviewed by an agent or the owner (Lesson.ts LessonView, the
  // row GET /api/v1/lessons/:id answers with)
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('lesson'), row: LessonViewSchema }),
  // a plan's review state changed by an ask, skip or unskip on the Lessons page (LessonReview.ts
  // LessonReviewPlan, the row POST /api/v1/lesson-reviews/ask answers with), to its owner
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('planReview'),
    row: LessonReviewPlanSchema,
  }),
  // a hub suggestion an agent filed, or the owner archived, reopened or made a card from
  // (HubSuggestion.ts HubSuggestionView, the row GET /api/v1/hub-suggestions/:id answers with), to
  // its owner
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('hubSuggestion'),
    row: HubSuggestionViewSchema,
  }),
  // the whole org chart, the shape GET /api/v1/org answers with, after an approved write_org request
  // changed it from the Inbox: the one chart write that is not the client's own
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('orgChart'), row: OrgChartViewSchema }),
  // a secret a server-side consumer read, with its fresh lastUsedAt (Secret.ts SecretView, the row
  // GET /api/v1/secrets answers with). A Claude token is also its account's `token`: the client
  // swaps it into the account whose token has this id
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('secret'), row: SecretViewSchema }),
  // a Claude account after a write to it other than a delete (created, renamed, made the default,
  // its token set, replaced or removed, its projects set, a project moved on or off it, or its token
  // Test recorded), the whole AccountView GET /api/v1/accounts answers with, token view included
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('account'), row: AccountViewSchema }),
  // a session's git worktree the hub created, marked needsAttention, put back to active or removed
  // (Worktree.ts WorktreeView, the row GET /api/v1/worktrees answers with)
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('worktree'), row: WorktreeViewSchema }),
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('worktreePublish'),
    row: WorktreePublishViewSchema,
  }),
  // a service instance whose state, failure, leases or idle stop changed (Services.ts
  // ServiceInstanceView, the row GET /api/v1/service-instances answers with), sent to every
  // signed-in client: services are the hub's, not a user's
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('serviceInstance'),
    row: ServiceInstanceViewSchema,
  }),
  // one service's settings after a PATCH (ServiceSettingsView), to every signed-in client
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('serviceSettings'),
    row: ServiceSettingsViewSchema,
  }),
  // the hub-wide service settings after a PATCH (ServicesView), to every signed-in client
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('services'), row: ServicesViewSchema }),
  // a project's service attachment after it was made or edited, or its instance, sessions or last
  // use changed (ServiceAttachment.ts AttachmentView), to the project's owner
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('serviceAttachment'),
    row: AttachmentViewSchema,
  }),
  // an attachment removed (its databases and user dropped): the ids for the client to drop
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('serviceAttachmentRemoved'),
    row: v.object({ id: v.number(), projectId: v.number() }),
  }),
  // an instance removed with the last attachment of its per-project service, to every client
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('serviceInstanceRemoved'),
    row: v.object({ id: v.number() }),
  }),
  // one toolchain's row (Toolchains.ts ToolchainView, as GET /api/v1/toolchains lists it) after its
  // settings changed, an install of one of its versions started or ended, a version's files were
  // removed, or the projects that pick one of its versions changed; to every signed-in client, since
  // the settings are the hub's
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('toolchain'),
    row: ToolchainViewSchema,
  }),
  // a project's toolchain picks after they were replaced (ProjectToolchainsView), to its owner
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('projectToolchains'),
    row: ProjectToolchainsViewSchema,
  }),
  // a project's editor whose state or roots changed (Editor.ts EditorView, the row
  // GET /api/v1/projects/:id/editor answers with, keyed by projectId), to its owner
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('editor'), row: EditorViewSchema }),
  // a host command logged, or ended (HostCommand.ts HostCommandView, the row
  // GET /api/v1/host/commands/:id answers with), to the user who owns it
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('hostCommand'),
    row: HostCommandViewSchema,
  }),
  // a piece of the output of a command that is running (HostCommand.ts HostCommandOutputChunk), to
  // the user who owns it. Not a whole row: the client appends it to the running row it holds
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('hostCommandOutput'),
    row: HostCommandOutputChunkSchema,
  }),
  // an agent's SSH access that was granted, replaced or revoked (SshAccess.ts SshAccessView, the
  // row GET /api/v1/agents/:id/ssh-access answers with), to the user who owns the agent
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('sshAccess'),
    row: SshAccessViewSchema,
  }),
  // a server that was added or changed: an edit, its key set or cleared, its host key confirmed, or
  // a connection that found a different host key (Server.ts ServerView, the row
  // GET /api/v1/servers/:id answers with), to its owner. A server that is deleted is not pushed
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('server'), row: ServerViewSchema }),
  // a remote MCP server that was added, changed, tested, or whose attached agents changed (McpServer.ts
  // McpServerView, the row GET /api/v1/mcp-servers lists), to its owner. A server that is deleted is
  // not pushed
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('mcpServer'),
    row: McpServerViewSchema,
  }),
  // a question an agent asked the owner in its session (SessionQuestion.ts SessionQuestionView, the
  // row GET /api/v1/sessions/:id/questions lists): when it is asked, answered (from any tab), or
  // closed because the agent's wait ran out or its run ended; to the session's owner
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('question'),
    row: SessionQuestionViewSchema,
  }),
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('reaction'),
    row: ReactionViewSchema,
  }),
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('walkthrough'),
    row: WalkthroughViewSchema,
  }),
  // an artifact an agent created or updated, or whose frame the owner moved or resized (Artifact.ts
  // ArtifactView, the list row, with its latestVersion and frameCount), to its owner: an open
  // viewer reloads the artifact over GET
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('artifact'), row: ArtifactSchema }),
  // the owner's pause of every session, after Pause all or Resume all (PauseAll.ts PauseAllState, the
  // row GET /api/v1/pause-all answers with), to its owner
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('pauseAll'),
    row: PauseAllStateSchema,
  }),
  // the database backup's settings or the status of its run changed (Backup.ts BackupView, the row
  // GET /api/v1/backup answers with), to the hub admin only
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('backup'), row: BackupViewSchema }),
  // the door verdict stored for a pull request's head, by a request for it or by the hub's sweep
  // (PullList.ts PullVerdictPush), to the project's owner: the pull list swaps it into its row
  v.object({
    type: v.literal('rowUpdated'),
    kind: v.literal('pullVerdict'),
    row: PullVerdictPushSchema,
  }),
  v.object({ type: v.literal('rowUpdated'), kind: v.literal('pull'), row: PullPushSchema }),
]);

export type RowUpdatedMessage = v.InferOutput<typeof RowUpdatedMessageSchema>;
