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
 * for the org chart's seats, lines and groups,
 * delete_agent, delete_rule, delete_runbook, delete_role, and list, read and withdraw their own
 * pending requests (list_library_changes, read_library_change, withdraw_library_change, which an agent
 * holding any of those has);
 * server/modules/library/changes.ts), and work the task board
 * (read_board, read_task, read_plan, accept_task, report_understanding, move_task, update_task, create_task,
 * watch, unwatch), verify finished cards (submit_verdict), review a finished plan (read_aar_pack, submit_aar), record, review and mark applied after action review lessons (record_lesson, review_lesson, mark_lesson_applied;
 * server/modules/board/), suggest changes to the hub itself for the owner to read (suggest_hub_change;
 * server/modules/board/hubSuggestions.ts), edit, cancel and list the cancelled plans they lead (edit_plan,
 * archive_plan, read_cancelled_plans; server/modules/board/agentPlans.ts), read and manage the owner's
 * scheduled jobs (list_scheduled_jobs, read_scheduled_job, create_scheduled_job, update_scheduled_job,
 * delete_scheduled_job, run_scheduled_job_now, preview_schedule, read_scheduled_runs,
 * read_scheduled_run; server/modules/scheduler/, sessions/hubScheduler.ts), and plan through the
 * guided planning questions (plan_start, plan_answer, plan_defer, plan_revisit, plan_abandon,
 * plan_status, plan_revise_parent; server/modules/planning/), and work in git and on GitHub
 * from a worktree of their own, with every commit, push, pull request, issue and CI read done by the
 * hub with the owner's GitHub token, and in a project with no GitHub repository a merge into its
 * default branch in the hub's own repository, and a request to give such a project a GitHub
 * repository (worktree_create, worktree_status, worktree_remove,
 * git_status, git_diff, git_log, git_show, git_read, git_commit, git_push, git_sync, git_merge, git_attach_github,
 * pr_create, pr_read, pr_proof,
 * pr_comment, pr_update,
 * pr_merge, pr_list, pr_diff, issue_read, issue_list, issue_comment, issue_create, pr_checks, ci_logs,
 * ci_runs, wait_for_checks, ci_rerun_failed, workflow_dispatch; server/modules/worktrees/), and see and start the databases and
 * caches their project attaches (services_status, services_start; server/modules/services/
 * projectTools.ts), and read a project's code at one commit and get citations pinned to it (recon;
 * server/modules/recon/), and keep notes for themselves and other agents (create_note, update_note,
 * delete_note, read_note, list_notes, which every agent has, and read_archived_notes, which is
 * attached; server/modules/sessions/hubNotes.ts over server/modules/notes/). Each
 * has one grant path (hubToolGrantPath; server/modules/org/reach.ts grantedHubTools): the ones in
 * attachedHubTools by naming them in the agent's own tool list, and every other one by the agent's
 * org chart lines alone, where a name in the tool list grants nothing; share_image (see
 * alwaysOnHubTools), share_file, forward_image, forward_file, hand_off and the five note tools are the exception to both: every agent has them.
 * ssh (a command on one of the user's own servers; server/modules/claude/tools/ssh.ts) and ssh_probe
 * (a fixed probe on one; sshProbe.ts) are granted by a third way: the user's per-agent SSH access
 * (sshAccessHubTools), never by the tool list or the org
 * chart lines, so the tool list cannot name it (AgentToolsSchema). ssh_access_request (an agent asks
 * the owner for SSH access) is every agent's by default and off only by the owner's per-agent switch,
 * the user's SSH switch or having no server (sshRequestHubTools), likewise never named in a tool list.
 * propose_notes_cleanup is granted by neither: only a notes cleanup session (shared/validation/
 * NoteCleanup.ts) is served it, whatever the agent's tools say (sessions/libraryDelivery.ts). The agent's board settings
 * also grant read_board, read_task, move_task and update_task, on top of its tool list (Board.ts boardHeldTools),
 * and a verifierLens on the agent grants submit_verdict (Agent.ts); a verifier session is also served
 * the read-only tools it checks claims with (verifierSessionHubTools).
 */
export const hubTools = [
  'mcp__hub__accept_task',
  'mcp__hub__agent_status',
  'mcp__hub__answer_agent',
  'mcp__hub__api_drive',
  'mcp__hub__archive_plan',
  'mcp__hub__artifact_create',
  'mcp__hub__artifact_read',
  'mcp__hub__artifact_update',
  'mcp__hub__ask_agent',
  'mcp__hub__ask_user_question',
  'mcp__hub__browser_click',
  'mcp__hub__browser_end_drive',
  'mcp__hub__browser_navigate',
  'mcp__hub__browser_run_script',
  'mcp__hub__browser_screenshot',
  'mcp__hub__browser_snapshot',
  'mcp__hub__browser_start_drive',
  'mcp__hub__browser_type',
  'mcp__hub__change_project',
  'mcp__hub__ci_logs',
  'mcp__hub__ci_rerun_failed',
  'mcp__hub__ci_runs',
  'mcp__hub__consult_agent',
  'mcp__hub__create_note',
  'mcp__hub__create_scheduled_job',
  'mcp__hub__create_task',
  'mcp__hub__delete_agent',
  'mcp__hub__delete_note',
  'mcp__hub__delete_role',
  'mcp__hub__delete_rule',
  'mcp__hub__delete_runbook',
  'mcp__hub__delete_scheduled_job',
  'mcp__hub__dispatch_agent',
  'mcp__hub__edit_plan',
  'mcp__hub__find_holders',
  'mcp__hub__forward_file',
  'mcp__hub__forward_image',
  'mcp__hub__git_attach_github',
  'mcp__hub__git_commit',
  'mcp__hub__git_diff',
  'mcp__hub__git_log',
  'mcp__hub__git_merge',
  'mcp__hub__git_push',
  'mcp__hub__git_read',
  'mcp__hub__git_show',
  'mcp__hub__git_status',
  'mcp__hub__git_sync',
  'mcp__hub__hand_off',
  'mcp__hub__issue_comment',
  'mcp__hub__issue_create',
  'mcp__hub__issue_list',
  'mcp__hub__issue_read',
  'mcp__hub__kill_agent',
  'mcp__hub__list_agents',
  'mcp__hub__list_library_changes',
  'mcp__hub__list_notes',
  'mcp__hub__list_projects',
  'mcp__hub__list_scheduled_jobs',
  'mcp__hub__mark_lesson_applied',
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
  'mcp__hub__pr_diff',
  'mcp__hub__pr_list',
  'mcp__hub__pr_merge',
  'mcp__hub__pr_proof',
  'mcp__hub__pr_read',
  'mcp__hub__pr_update',
  'mcp__hub__preview_schedule',
  'mcp__hub__read_aar_pack',
  'mcp__hub__read_agent',
  'mcp__hub__propose_notes_cleanup',
  'mcp__hub__read_archived_notes',
  'mcp__hub__read_board',
  'mcp__hub__read_cancelled_plans',
  'mcp__hub__read_library_change',
  'mcp__hub__read_note',
  'mcp__hub__read_plan',
  'mcp__hub__read_role',
  'mcp__hub__read_rule',
  'mcp__hub__read_runbook',
  'mcp__hub__read_scheduled_job',
  'mcp__hub__read_scheduled_run',
  'mcp__hub__read_scheduled_runs',
  'mcp__hub__read_task',
  'mcp__hub__read_tools',
  'mcp__hub__recon',
  'mcp__hub__record_lesson',
  'mcp__hub__release_library_change',
  'mcp__hub__report_understanding',
  'mcp__hub__resume_agent',
  'mcp__hub__review_lesson',
  'mcp__hub__run_scheduled_job_now',
  'mcp__hub__services_start',
  'mcp__hub__services_status',
  'mcp__hub__share_file',
  'mcp__hub__share_image',
  'mcp__hub__ssh',
  'mcp__hub__ssh_access_request',
  'mcp__hub__ssh_fetch',
  'mcp__hub__ssh_probe',
  'mcp__hub__stepper',
  'mcp__hub__stop_agent',
  'mcp__hub__submit_aar',
  'mcp__hub__submit_verdict',
  'mcp__hub__suggest',
  'mcp__hub__suggest_hub_change',
  'mcp__hub__toolchain_request',
  'mcp__hub__unwatch',
  'mcp__hub__update_note',
  'mcp__hub__update_scheduled_job',
  'mcp__hub__update_task',
  'mcp__hub__view_org',
  'mcp__hub__wait_for_agents',
  'mcp__hub__wait_for_checks',
  'mcp__hub__wait_for_run',
  'mcp__hub__watch',
  'mcp__hub__watch_run',
  'mcp__hub__withdraw_library_change',
  'mcp__hub__workflow_dispatch',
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
 * (alwaysOnHubTools), which every agent has. Four of these, read_board, read_task,
 * move_task and update_task, are also granted by the agent's board settings (Board.ts boardHeldTools).
 * read_runbook is also granted to any session that receives a runbook, with no tick (reach.ts).
 */
export const attachedHubTools = [
  'mcp__hub__accept_task',
  'mcp__hub__api_drive',
  'mcp__hub__archive_plan',
  'mcp__hub__ask_user_question',
  'mcp__hub__browser_click',
  'mcp__hub__browser_end_drive',
  'mcp__hub__browser_navigate',
  'mcp__hub__browser_run_script',
  'mcp__hub__browser_screenshot',
  'mcp__hub__browser_snapshot',
  'mcp__hub__browser_start_drive',
  'mcp__hub__browser_type',
  'mcp__hub__change_project',
  'mcp__hub__ci_logs',
  'mcp__hub__ci_rerun_failed',
  'mcp__hub__ci_runs',
  'mcp__hub__create_scheduled_job',
  'mcp__hub__create_task',
  'mcp__hub__delete_agent',
  'mcp__hub__delete_role',
  'mcp__hub__delete_rule',
  'mcp__hub__delete_runbook',
  'mcp__hub__delete_scheduled_job',
  'mcp__hub__edit_plan',
  'mcp__hub__git_attach_github',
  'mcp__hub__git_commit',
  'mcp__hub__git_diff',
  'mcp__hub__git_log',
  'mcp__hub__git_merge',
  'mcp__hub__git_push',
  'mcp__hub__git_read',
  'mcp__hub__git_show',
  'mcp__hub__git_status',
  'mcp__hub__git_sync',
  'mcp__hub__issue_comment',
  'mcp__hub__issue_create',
  'mcp__hub__issue_list',
  'mcp__hub__issue_read',
  'mcp__hub__list_library_changes',
  'mcp__hub__list_projects',
  'mcp__hub__list_scheduled_jobs',
  'mcp__hub__mark_lesson_applied',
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
  'mcp__hub__pr_diff',
  'mcp__hub__pr_list',
  'mcp__hub__pr_merge',
  'mcp__hub__pr_proof',
  'mcp__hub__pr_read',
  'mcp__hub__pr_update',
  'mcp__hub__preview_schedule',
  'mcp__hub__read_aar_pack',
  'mcp__hub__read_agent',
  'mcp__hub__read_archived_notes',
  'mcp__hub__read_board',
  'mcp__hub__read_cancelled_plans',
  'mcp__hub__read_library_change',
  'mcp__hub__read_plan',
  'mcp__hub__read_role',
  'mcp__hub__read_rule',
  'mcp__hub__read_runbook',
  'mcp__hub__read_scheduled_job',
  'mcp__hub__read_scheduled_run',
  'mcp__hub__read_scheduled_runs',
  'mcp__hub__read_task',
  'mcp__hub__read_tools',
  'mcp__hub__recon',
  'mcp__hub__record_lesson',
  'mcp__hub__release_library_change',
  'mcp__hub__report_understanding',
  'mcp__hub__review_lesson',
  'mcp__hub__run_scheduled_job_now',
  'mcp__hub__services_start',
  'mcp__hub__services_status',
  'mcp__hub__stepper',
  'mcp__hub__submit_aar',
  'mcp__hub__suggest_hub_change',
  'mcp__hub__unwatch',
  'mcp__hub__update_scheduled_job',
  'mcp__hub__update_task',
  'mcp__hub__view_org',
  'mcp__hub__wait_for_checks',
  'mcp__hub__wait_for_run',
  'mcp__hub__watch',
  'mcp__hub__watch_run',
  'mcp__hub__workflow_dispatch',
  'mcp__hub__withdraw_library_change',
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
 * The read-only hub tools a verifier session (a session the hub launched to verify a card, named by
 * a taskVerifications row: server/modules/board/verify.ts) is served on top of its agent's grant
 * (server/modules/sessions/hubGrant.ts verifierSessionGranted). They go to that session only, never
 * to the agent's other sessions, so a verifierLens widens no normal session's reads. read_task
 * answers there for the card it was launched for and no other (server/modules/board/visibility.ts);
 * pr_checks and ci_logs read the CI of a pushed branch's pull request with their branch field. The
 * verdict itself, submit_verdict, is the lens's per-agent grant (server/modules/org/reach.ts).
 */
export const verifierSessionHubTools = [
  'mcp__hub__ci_logs',
  'mcp__hub__pr_checks',
  'mcp__hub__read_task',
] as const satisfies ReadonlyArray<HubToolName>;

/*
 * The hub tools every agent has, whatever its tool list, its seat or its org lines say: the three
 * artifact tools (artifact_create, artifact_update, artifact_read: any agent of the user reads and
 * updates any artifact of the user, an artifact being a canvas of frames; modules/artifacts/), share_image,
 * which shows the owner an image in the session's chat, share_file, which does the same for a file, forward_image, which passes an image in the
 * session on to the agent that dispatched it or to the owner's main chat (sessions/hubForward.ts), forward_file, which does the same for a file, hand_off, which hands the session's own work
 * to a fresh successor (sessions/hubHandOff.ts), and the note tools (create_note,
 * update_note, delete_note, read_note, list_notes), which keep notes the agent writes for itself
 * and for the agents its audience reaches (server/modules/notes/audience.ts). They are on the
 * agent's Tools tab for no one (the catalog, library/toolCatalog.ts, leaves them out) and no tool
 * list needs to name them: a list that still does stays valid and the name does nothing. Reach is
 * not widened: share_image and share_file only read the session's own folders (images/share.ts), forward_image and forward_file only pass an image or file of the session's own up its own chain of dispatchers, hand_off only moves the caller's own session's work, and a note tool
 * only reads and writes the calling agent's own notes and the audience's.
 */
export const alwaysOnHubTools = [
  'mcp__hub__artifact_create',
  'mcp__hub__artifact_read',
  'mcp__hub__artifact_update',
  'mcp__hub__create_note',
  'mcp__hub__delete_note',
  'mcp__hub__forward_file',
  'mcp__hub__forward_image',
  'mcp__hub__hand_off',
  'mcp__hub__list_notes',
  'mcp__hub__read_note',
  'mcp__hub__share_file',
  'mcp__hub__share_image',
  'mcp__hub__toolchain_request',
  'mcp__hub__update_note',
] as const satisfies ReadonlyArray<HubToolName>;

/*
 * The built-in tools that make an agent a coding agent: one that holds any of them in its own tool
 * list can change files, so it gets the git kit below by default.
 */
export const codingClaudeTools = ['Edit', 'Write', 'Bash'] as const satisfies ReadonlyArray<
  (typeof claudeTools)[number]
>;

/*
 * The git kit: the hub tools an agent holding Edit, Write or Bash has by default, so it can work in
 * a worktree of its own and report a branch instead of reporting up that it has no git access
 * (server/modules/org/reach.ts grantedHubTools). They stay attachable like any attached tool, so an
 * agent with none of the coding tools still has them by a tick on its Tools tab. Every other git,
 * pull request, issue and CI tool stays opt-in: the ones that publish (pr_create, pr_update,
 * pr_comment, issue_create, issue_comment, ci_rerun_failed, workflow_dispatch) and the ones that land or rewire
 * (git_merge, pr_merge, git_attach_github).
 */
export const codingAgentHubTools = [
  'mcp__hub__ci_logs',
  'mcp__hub__git_commit',
  'mcp__hub__git_diff',
  'mcp__hub__git_log',
  'mcp__hub__git_push',
  'mcp__hub__git_status',
  'mcp__hub__git_sync',
  'mcp__hub__issue_read',
  'mcp__hub__pr_checks',
  'mcp__hub__pr_proof',
  'mcp__hub__pr_read',
  'mcp__hub__wait_for_checks',
  'mcp__hub__wait_for_run',
  'mcp__hub__watch_run',
  'mcp__hub__worktree_create',
  'mcp__hub__worktree_remove',
  'mcp__hub__worktree_status',
] as const satisfies ReadonlyArray<(typeof attachedHubTools)[number]>;

// Whether a tool list holds Edit, Write or Bash, which gives the agent the git kit by default.
export const holdsCodingTool = (tools: ReadonlyArray<string>): boolean =>
  tools.some((name) => (codingClaudeTools as ReadonlyArray<string>).includes(name));

export const holdsEditingTool = (tools: ReadonlyArray<string>): boolean =>
  tools.some((name) => name === 'Edit' || name === 'Write');

// Whether the git kit gives an agent with this tool list the named hub tool by default.
export const isGitKitDefaultOn = (name: string, tools: ReadonlyArray<string>): boolean =>
  (codingAgentHubTools as ReadonlyArray<string>).includes(name) && holdsCodingTool(tools);

const ciReadHubTools = [
  'mcp__hub__ci_runs',
  'mcp__hub__pr_checks',
] as const satisfies ReadonlyArray<HubToolName>;

export const derivedCiHubTools = [
  'mcp__hub__ci_logs',
  'mcp__hub__watch_run',
  'mcp__hub__wait_for_run',
] as const satisfies ReadonlyArray<HubToolName>;

export const holdsCiReadTool = (tools: ReadonlyArray<string>): boolean =>
  tools.some((name) => (ciReadHubTools as ReadonlyArray<string>).includes(name));

export const isCiDerivedOn = (name: string, tools: ReadonlyArray<string>): boolean =>
  (derivedCiHubTools as ReadonlyArray<string>).includes(name) && holdsCiReadTool(tools);

const prReadHubTools = [
  'mcp__hub__pr_read',
  'mcp__hub__pr_checks',
] as const satisfies ReadonlyArray<HubToolName>;

export const derivedProofHubTools = [
  'mcp__hub__pr_proof',
] as const satisfies ReadonlyArray<HubToolName>;

export const holdsPrReadTool = (tools: ReadonlyArray<string>): boolean =>
  tools.some((name) => (prReadHubTools as ReadonlyArray<string>).includes(name));

export const isProofDerivedOn = (name: string, tools: ReadonlyArray<string>): boolean =>
  (derivedProofHubTools as ReadonlyArray<string>).includes(name) && holdsPrReadTool(tools);

export const READ_TOOL_NAME = 'Read';

export const isAlwaysOnClaudeTool = (name: string): boolean => name === READ_TOOL_NAME;

export const TOOL_SEARCH_NAME = 'ToolSearch';

const MCP_TOOL_PREFIX = 'mcp__';

export const withToolSearch = (tools: ReadonlyArray<string>): Array<string> =>
  tools.some((name) => name.startsWith(MCP_TOOL_PREFIX)) && !tools.includes(TOOL_SEARCH_NAME)
    ? [...tools, TOOL_SEARCH_NAME]
    : [...tools];

export const withAlwaysOnClaudeTools = (
  tools: ReadonlyArray<string>,
  holdsRemoteTools: boolean,
): Array<string> => {
  if (tools.length === 0 && !holdsRemoteTools) return [];
  return tools.includes(READ_TOOL_NAME) ? [...tools] : [...tools, READ_TOOL_NAME];
};

/*
 * The hub tools that file a Library change request for the owner's Inbox: the write and delete
 * tools. An agent holding any of them also has the three tools below, which list, read and
 * withdraw its own requests (server/modules/claude/tools/libraryChanges.ts). They are attachable
 * too (attachedHubTools): an agent that files no change, such as one that reads the pending
 * changes of others, holds them by its tool list alone.
 */
export const libraryWriteHubTools = [
  'mcp__hub__delete_agent',
  'mcp__hub__delete_role',
  'mcp__hub__delete_rule',
  'mcp__hub__delete_runbook',
  'mcp__hub__write_agent',
  'mcp__hub__write_org',
  'mcp__hub__write_project',
  'mcp__hub__write_role',
  'mcp__hub__write_rule',
  'mcp__hub__write_runbook',
] as const satisfies ReadonlyArray<(typeof attachedHubTools)[number]>;

export const libraryChangeHubTools = [
  'mcp__hub__list_library_changes',
  'mcp__hub__read_library_change',
  'mcp__hub__withdraw_library_change',
] as const satisfies ReadonlyArray<HubToolName>;

/*
 * The hub tools the user's per-agent SSH access grants (shared/validation/SshAccess.ts,
 * server/modules/hostAccess/sshAccess.ts): the agent has them only while its access is live, and which
 * ones by its level: observe gives ssh_probe, admin gives ssh_probe, ssh and ssh_fetch. They are not attachable:
 * the tool list cannot name them (AgentToolsSchema refuses it, so an agent's write_agent proposal
 * cannot either), the catalog leaves them out, and every call checks the access and its level again.
 */
export const sshObserveHubTools = [
  'mcp__hub__ssh_probe',
] as const satisfies ReadonlyArray<HubToolName>;
export const sshAdminHubTools = [
  'mcp__hub__ssh_probe',
  'mcp__hub__ssh',
  'mcp__hub__ssh_fetch',
] as const satisfies ReadonlyArray<HubToolName>;
export const sshAccessHubTools = sshAdminHubTools;

export type SshAccessHubToolName = (typeof sshAccessHubTools)[number];

/*
 * The hub tool an agent asks for SSH access with (server/modules/claude/tools/sshAccessRequest.ts):
 * every agent has it by default, and not otherwise only while the user's SSH switch is on, the user
 * has a server, and the owner has not switched "Can ask for SSH access" off for that agent
 * (server/modules/hostAccess/sshRequestAvailability.ts). Like ssh it is not attachable: the tool
 * list cannot name it, and the owner's per-agent switch is a setting of its own (SshAccess.ts).
 */
export const sshRequestHubTools = [
  'mcp__hub__ssh_access_request',
] as const satisfies ReadonlyArray<HubToolName>;

export type SshRequestHubToolName = (typeof sshRequestHubTools)[number];

// Both tools of the SSH feature, which only the user's SSH settings grant, never a tool list.
export const sshFeatureHubTools = [...sshAccessHubTools, ...sshRequestHubTools] as const;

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

export const isAlwaysOnHubTool = (name: string): boolean =>
  (alwaysOnHubTools as ReadonlyArray<string>).includes(name);

export const isCleanupSessionHubTool = (name: string): boolean =>
  (cleanupSessionHubTools as ReadonlyArray<string>).includes(name);

export const isSshAccessHubTool = (name: string): name is SshAccessHubToolName =>
  (sshAccessHubTools as ReadonlyArray<string>).includes(name);

export const isSshRequestHubTool = (name: string): name is SshRequestHubToolName =>
  (sshRequestHubTools as ReadonlyArray<string>).includes(name);

// The refusal when a tool list names one of the SSH tools: shown to the owner by a save and to the
// agent by a write_agent proposal. The bare names `ssh`, `ssh_probe`, `ssh_fetch` and `ssh_access_request` are the ones an agent
// calls them by.
export const isSshToolName = (name: string): boolean =>
  isSshAccessHubTool(name) ||
  isSshRequestHubTool(name) ||
  name === 'ssh' ||
  name === 'ssh_probe' ||
  name === 'ssh_fetch' ||
  name === 'ssh_access_request';

export const sshToolInListMessage = (name: string): string =>
  isSshRequestHubTool(name) || name === 'ssh_access_request'
    ? `${name} cannot be in a tool list: every agent may ask for SSH access unless the owner switches it off for that agent on its Tools tab, which an agent's request cannot change`
    : `${name} cannot be in a tool list: the ssh tools come only from the user's SSH access for the agent, which an agent's request cannot change`;

/** How a hub tool reaches an agent; each hub tool has exactly one path. */
export type HubToolGrantPath =
  'attached' | 'always-on' | 'cleanup-session' | 'ssh-access' | 'ssh-request' | 'lines';

/** The grant path of a hub tool; undefined for a name that is not a hub tool (a built-in tool). */
export const hubToolGrantPath = (name: string): HubToolGrantPath | undefined => {
  if (!isHubTool(name)) return undefined;
  if (isAttachedHubTool(name)) return 'attached';
  if (isAlwaysOnHubTool(name)) return 'always-on';
  if (isCleanupSessionHubTool(name)) return 'cleanup-session';
  if (isSshAccessHubTool(name)) return 'ssh-access';
  if (isSshRequestHubTool(name)) return 'ssh-request';
  return 'lines';
};

// A hub tool the org chart lines alone grant: naming it in the agent's tool list grants nothing.
export const isLineGrantedHubTool = (name: string): name is HubToolName =>
  hubToolGrantPath(name) === 'lines';

export const claudeEffort = {
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
  XHIGH: 'xhigh',
  MAX: 'max',
} as const;
