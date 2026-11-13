export const claudeModel = {
  HAIKU: 'haiku',
  SONNET: 'sonnet',
  OPUS: 'opus',
  FABLE: 'fable',
} as const;

/*
 * The tools an agent may be given: the hub's own list, not everything the SDK ships. An agent's
 * tools are its blast radius, so a tool is offered only once someone decides it should be; the SDK
 * has more (it can message, schedule, push notifications, spawn agents). Adding one is a line here.
 * server/modules/library/agents.ts checks at compile time that every name exists in the SDK.
 */
export const claudeTools = [
  'Bash',
  'Edit',
  'Glob',
  'Grep',
  'NotebookEdit',
  'Read',
  'TodoWrite',
  'WebFetch',
  'WebSearch',
  'Write',
] as const;

/*
 * The hub's own tools an agent may be given, by the name the agent's CLI knows them by: each is
 * served by the hub process itself (server/modules/claude/tools/), not by the SDK. They let an agent
 * dispatch or consult other agents, follow, pause and stop their work, ask or answer questions
 * along a delegate line, ask the owner a question in their own session (ask_user_question, only for
 * an agent the owner talks to directly; server/modules/sessions/ownerQuestions.ts), read the org chart, read every tool the hub offers (read_tools), read the owner's
 * agents, roles, rules and runbooks,
 * list the owner's projects (list_projects), move their own session to another of the projects
 * attached to them or to no project (change_project), and
 * propose changes to them, or deleting them, that apply only once the owner approves (write_agent,
 * write_rule, write_runbook, write_role, write_project for a project's description only, write_org
 * for the org chart's seats and lines,
 * delete_agent, delete_rule, delete_runbook, delete_role;
 * server/modules/library/changes.ts), and work the task board
 * (read_board, read_task, read_plan, accept_task, report_understanding, move_task, update_task, create_task,
 * watch, unwatch), verify finished cards (submit_verdict), review a finished plan (read_aar_pack, submit_aar), record and review after action review lessons (record_lesson, review_lesson;
 * server/modules/board/), edit, cancel and list the cancelled plans they lead (edit_plan,
 * archive_plan, read_cancelled_plans; server/modules/board/agentPlans.ts), and plan through the
 * guided planning questions (plan_start, plan_answer, plan_defer, plan_revisit, plan_abandon,
 * plan_status, plan_revise_parent; server/modules/planning/), and work in git and on GitHub
 * from a worktree of their own, with every commit, push, pull request, issue and CI read done by the
 * hub with the owner's GitHub token, and in a project with no GitHub repository a merge into its
 * default branch in the hub's own repository, and a request to give such a project a GitHub
 * repository (worktree_create, worktree_status, worktree_remove,
 * git_status, git_diff, git_log, git_commit, git_push, git_sync, git_merge, git_attach_github,
 * pr_create, pr_read,
 * pr_comment, pr_update,
 * pr_merge, issue_read, issue_list, issue_comment, issue_create, pr_checks, ci_logs,
 * wait_for_checks, ci_rerun_failed; server/modules/worktrees/), and see and start the databases and
 * caches their project attaches (services_status, services_start; server/modules/services/
 * projectTools.ts), and read a project's code at one commit and get citations pinned to it (recon;
 * server/modules/recon/), and keep notes for themselves and other agents (create_note, update_note,
 * delete_note, read_note, list_notes, which every agent has, and read_archived_notes, which is
 * attached; server/modules/sessions/hubNotes.ts over server/modules/notes/). Each
 * is granted one of three ways (server/modules/org/reach.ts grantedHubTools): the ones in
 * attachedHubTools by naming them in the agent's own tool list, and every other one by the agent's
 * org chart lines alone, where a name in the tool list grants nothing; share_image (see
 * alwaysOnHubTools) and the five note tools are the exception to both: every agent has them.
 * The three server tools (serverTools: server_list, server_observe, server_run) are granted by a
 * fourth way: the user's per-agent, per-server grants (server/modules/hostAccess/serverGrants.ts),
 * never by the tool list or the org chart lines, so the tool list cannot name them (AgentToolsSchema).
 * propose_notes_cleanup is granted by neither: only a notes cleanup session (shared/validation/
 * NoteCleanup.ts) is served it, whatever the agent's tools say (sessions/libraryDelivery.ts). The agent's board settings
 * also grant read_board, read_task and move_task, on top of its tool list (Board.ts boardHeldTools),
 * and a verifierLens on the agent grants submit_verdict (Agent.ts).
 */
export const hubTools = [
  'mcp__hub__accept_task',
  'mcp__hub__agent_status',
  'mcp__hub__answer_agent',
  'mcp__hub__archive_plan',
  'mcp__hub__ask_agent',
  'mcp__hub__ask_user_question',
  'mcp__hub__change_project',
  'mcp__hub__ci_logs',
  'mcp__hub__ci_rerun_failed',
  'mcp__hub__consult_agent',
  'mcp__hub__create_note',
  'mcp__hub__create_task',
  'mcp__hub__delete_agent',
  'mcp__hub__delete_note',
  'mcp__hub__delete_role',
  'mcp__hub__delete_rule',
  'mcp__hub__delete_runbook',
  'mcp__hub__dispatch_agent',
  'mcp__hub__edit_plan',
  'mcp__hub__git_attach_github',
  'mcp__hub__git_commit',
  'mcp__hub__git_diff',
  'mcp__hub__git_log',
  'mcp__hub__git_merge',
  'mcp__hub__git_push',
  'mcp__hub__git_status',
  'mcp__hub__git_sync',
  'mcp__hub__issue_comment',
  'mcp__hub__issue_create',
  'mcp__hub__issue_list',
  'mcp__hub__issue_read',
  'mcp__hub__list_agents',
  'mcp__hub__list_notes',
  'mcp__hub__list_projects',
  'mcp__hub__move_task',
  'mcp__hub__pause_agent',
  'mcp__hub__plan_abandon',
  'mcp__hub__plan_answer',
  'mcp__hub__plan_defer',
  'mcp__hub__plan_revise_parent',
  'mcp__hub__plan_revisit',
  'mcp__hub__plan_start',
  'mcp__hub__plan_status',
  'mcp__hub__pr_checks',
  'mcp__hub__pr_comment',
  'mcp__hub__pr_create',
  'mcp__hub__pr_merge',
  'mcp__hub__pr_read',
  'mcp__hub__pr_update',
  'mcp__hub__read_aar_pack',
  'mcp__hub__read_agent',
  'mcp__hub__propose_notes_cleanup',
  'mcp__hub__read_archived_notes',
  'mcp__hub__read_board',
  'mcp__hub__read_cancelled_plans',
  'mcp__hub__read_note',
  'mcp__hub__read_plan',
  'mcp__hub__read_role',
  'mcp__hub__read_rule',
  'mcp__hub__read_runbook',
  'mcp__hub__read_task',
  'mcp__hub__read_tools',
  'mcp__hub__recon',
  'mcp__hub__record_lesson',
  'mcp__hub__report_understanding',
  'mcp__hub__resume_agent',
  'mcp__hub__review_lesson',
  'mcp__hub__server_list',
  'mcp__hub__server_observe',
  'mcp__hub__server_run',
  'mcp__hub__services_start',
  'mcp__hub__services_status',
  'mcp__hub__share_image',
  'mcp__hub__stop_agent',
  'mcp__hub__submit_aar',
  'mcp__hub__submit_verdict',
  'mcp__hub__unwatch',
  'mcp__hub__update_note',
  'mcp__hub__update_task',
  'mcp__hub__view_org',
  'mcp__hub__wait_for_agents',
  'mcp__hub__wait_for_checks',
  'mcp__hub__watch',
  'mcp__hub__worktree_create',
  'mcp__hub__worktree_remove',
  'mcp__hub__worktree_status',
  'mcp__hub__write_agent',
  'mcp__hub__write_org',
  'mcp__hub__write_project',
  'mcp__hub__write_role',
  'mcp__hub__write_rule',
  'mcp__hub__write_runbook',
] as const;

export type HubToolName = (typeof hubTools)[number];

export const isHubTool = (name: string): name is HubToolName =>
  (hubTools as ReadonlyArray<string>).includes(name);

/*
 * The hub tools granted by attaching: the owner ticks one on the agent's Tools tab, like Read or
 * Bash, and the agent has it whether or not it has a seat or lines in the org chart.
 * ask_user_question is here and never on a line: it is for an agent the owner talks to directly,
 * which the owner picks one by one, and no org line says that. Every hub tool
 * not listed here is granted by the org chart lines only, except the always-on ones
 * (alwaysOnHubTools), which every agent has. Three of these, read_board, read_task and
 * move_task, are also granted by the agent's board settings (Board.ts boardHeldTools).
 */
export const attachedHubTools = [
  'mcp__hub__accept_task',
  'mcp__hub__archive_plan',
  'mcp__hub__ask_user_question',
  'mcp__hub__change_project',
  'mcp__hub__ci_logs',
  'mcp__hub__ci_rerun_failed',
  'mcp__hub__create_task',
  'mcp__hub__delete_agent',
  'mcp__hub__delete_role',
  'mcp__hub__delete_rule',
  'mcp__hub__delete_runbook',
  'mcp__hub__edit_plan',
  'mcp__hub__git_attach_github',
  'mcp__hub__git_commit',
  'mcp__hub__git_diff',
  'mcp__hub__git_log',
  'mcp__hub__git_merge',
  'mcp__hub__git_push',
  'mcp__hub__git_status',
  'mcp__hub__git_sync',
  'mcp__hub__issue_comment',
  'mcp__hub__issue_create',
  'mcp__hub__issue_list',
  'mcp__hub__issue_read',
  'mcp__hub__list_projects',
  'mcp__hub__move_task',
  'mcp__hub__plan_abandon',
  'mcp__hub__plan_answer',
  'mcp__hub__plan_defer',
  'mcp__hub__plan_revise_parent',
  'mcp__hub__plan_revisit',
  'mcp__hub__plan_start',
  'mcp__hub__plan_status',
  'mcp__hub__pr_checks',
  'mcp__hub__pr_comment',
  'mcp__hub__pr_create',
  'mcp__hub__pr_merge',
  'mcp__hub__pr_read',
  'mcp__hub__pr_update',
  'mcp__hub__read_aar_pack',
  'mcp__hub__read_agent',
  'mcp__hub__read_archived_notes',
  'mcp__hub__read_board',
  'mcp__hub__read_cancelled_plans',
  'mcp__hub__read_plan',
  'mcp__hub__read_role',
  'mcp__hub__read_rule',
  'mcp__hub__read_runbook',
  'mcp__hub__read_task',
  'mcp__hub__read_tools',
  'mcp__hub__recon',
  'mcp__hub__record_lesson',
  'mcp__hub__report_understanding',
  'mcp__hub__review_lesson',
  'mcp__hub__services_start',
  'mcp__hub__services_status',
  'mcp__hub__submit_aar',
  'mcp__hub__unwatch',
  'mcp__hub__update_task',
  'mcp__hub__view_org',
  'mcp__hub__wait_for_checks',
  'mcp__hub__watch',
  'mcp__hub__worktree_create',
  'mcp__hub__worktree_remove',
  'mcp__hub__worktree_status',
  'mcp__hub__write_agent',
  'mcp__hub__write_org',
  'mcp__hub__write_project',
  'mcp__hub__write_role',
  'mcp__hub__write_rule',
  'mcp__hub__write_runbook',
] as const satisfies ReadonlyArray<HubToolName>;

/*
 * The hub tools that act on the user's servers, by stored name. The user grants access per agent and
 * per server on the agent's Tools tab (server/modules/hostAccess/serverGrants.ts): any active grant
 * gives server_list and server_observe (serverObserveTools), and a grant at level 'admin' adds
 * server_run. They are not attachable: the tool list cannot name them (AgentToolsSchema refuses the
 * names, so an agent's write_agent proposal cannot either), and each call checks the grant again.
 * The handlers are claude/tools/serverTools.ts.
 */
export const serverTools = [
  'mcp__hub__server_list',
  'mcp__hub__server_observe',
  'mcp__hub__server_run',
] as const satisfies ReadonlyArray<HubToolName>;

export type ServerToolName = (typeof serverTools)[number];

export const serverObserveTools = [
  'mcp__hub__server_list',
  'mcp__hub__server_observe',
] as const satisfies ReadonlyArray<ServerToolName>;

export const isServerTool = (name: string): name is ServerToolName =>
  (serverTools as ReadonlyArray<string>).includes(name);

// The name an agent calls a server tool by (server_run), as its refusals and descriptions say it.
export const serverToolShortName = (name: ServerToolName): string => name.replace('mcp__hub__', '');

/*
 * The hub tools every agent has, whatever its tool list, its seat or its org lines say: share_image,
 * which shows the owner an image in the session's chat, and the note tools (create_note,
 * update_note, delete_note, read_note, list_notes), which keep notes the agent writes for itself
 * and for the agents its audience reaches (server/modules/notes/audience.ts). They are on the
 * agent's Tools tab for no one (the catalog, library/toolCatalog.ts, leaves them out) and no tool
 * list needs to name them: a list that still does stays valid and the name does nothing. Reach is
 * not widened: share_image only reads the session's own folders (images/share.ts), and a note tool
 * only reads and writes the calling agent's own notes and the audience's.
 */
export const alwaysOnHubTools = [
  'mcp__hub__create_note',
  'mcp__hub__delete_note',
  'mcp__hub__list_notes',
  'mcp__hub__read_note',
  'mcp__hub__share_image',
  'mcp__hub__update_note',
] as const satisfies ReadonlyArray<HubToolName>;

// The hub tools served only to a session of a kind, never granted by an agent's tool list or chart:
// a notes cleanup session (shared/validation/NoteCleanup.ts) is served these.
export const cleanupSessionHubTools = [
  'mcp__hub__propose_notes_cleanup',
] as const satisfies ReadonlyArray<HubToolName>;

/*
 * Hub tools that were removed, by stored name, with what replaces each. A tool list saved before the
 * removal (an agent row, a pending library change, a change's history snapshot) may still name one:
 * reads drop it (withoutRetiredTools) so it is never served, counted or mistaken for an SDK tool,
 * and a write naming one is refused with the replacement (AgentToolsSchema).
 */
export const retiredHubTools: Readonly<Record<string, string>> = {
  mcp__hub__create_plan:
    'plan_start (the guided planning tool: plan_start, then plan_answer, is the only way an agent writes a plan)',
};

export const isRetiredHubTool = (name: string): boolean => Object.hasOwn(retiredHubTools, name);

export const withoutRetiredTools = (tools: ReadonlyArray<string>): Array<string> =>
  tools.filter((name) => !isRetiredHubTool(name));

export const isAttachedHubTool = (name: string): boolean =>
  (attachedHubTools as ReadonlyArray<string>).includes(name);

// The message of the refusal when a tool list names a server tool: shown to the owner by a save and
// to the agent by a write_agent proposal.
export const serverToolInListMessage = (name: string): string =>
  `${name} cannot be in a tool list: server tools come from the user's per-server grants on the agent's Tools tab, which an agent's request cannot change`;

export const isAlwaysOnHubTool = (name: string): boolean =>
  (alwaysOnHubTools as ReadonlyArray<string>).includes(name);

// A hub tool the org chart lines alone grant: naming it in the agent's tool list grants nothing.
// The server tools are not one: the user's server grants give them, and the tool list cannot name them.
export const isLineGrantedHubTool = (name: string): name is HubToolName =>
  isHubTool(name) && !isAttachedHubTool(name) && !isAlwaysOnHubTool(name) && !isServerTool(name);

export const claudeEffort = {
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
  XHIGH: 'xhigh',
  MAX: 'max',
} as const;
