import type {
  alwaysOnHubTools,
  libraryChangeHubTools,
  claudeTools,
  hubTools,
  sshAccessHubTools,
  sshRequestHubTools,
} from '../../../shared/validation/Claude';
import { toolCategory } from '../../../shared/validation/ToolCatalog';
import type { ToolCatalog, ToolGroup } from '../../../shared/validation/ToolCatalog';

/*
 * The tool picker's catalog (shared/validation/ToolCatalog.ts): every tool the hub offers, the
 * SDK's (claudeTools) and its own (hubTools), mapped to a closed category, a friendly label and a
 * one-line description. The label is what the owner reads as the tool's name in the UI, and it
 * lives only here; the CLI name stays the tool's identity everywhere else (the agent's stored
 * tools, its prompt). The two records below are exhaustive over the name lists, so adding a tool
 * to shared/validation/Claude.ts fails the build here until it has a category, a label and a
 * description; the SSH tools (sshAccessHubTools, sshRequestHubTools) are left out because the user's per-agent SSH access and the owner's per-agent request switch give them, not a tick; the library change tools (libraryChangeHubTools), which an agent has while it holds a library write or delete tool and no one ticks; the always-on hub tools (alwaysOnHubTools: share_image and the note tools) are the
 * exception, since every agent has them and no one picks them. Token costs are not part of the catalog.
 */

type Category = (typeof toolCategory)[number];

interface Entry {
  category: Category;
  label: string;
  description: string;
}

const LABELS: Record<Category, string> = {
  files: 'File access',
  shell: 'Shell',
  web: 'Internet access',
  work: 'Planning and notebooks',
  notes: 'Agent notes',
  hub: 'Hub management',
  hubSuggestions: 'Hub suggestions',
  library: 'Library tools',
  board: 'Task board',
  planning: 'Planning',
  git: 'Git',
  services: 'Services',
};

const BUILTIN: Record<(typeof claudeTools)[number], Entry> = {
  Read: { category: 'files', label: 'Read', description: 'Reads a file from the workspace' },
  Write: { category: 'files', label: 'Write', description: 'Creates or overwrites a file' },
  Edit: { category: 'files', label: 'Edit', description: 'Replaces exact text in a file' },
  Glob: { category: 'files', label: 'Glob', description: 'Finds files by name pattern' },
  Grep: { category: 'files', label: 'Grep', description: 'Searches file contents' },
  Bash: { category: 'shell', label: 'Bash', description: 'Runs a shell command in the workspace' },
  WebFetch: {
    category: 'web',
    label: 'WebFetch',
    description: 'Fetches a web page and reads it',
  },
  WebSearch: { category: 'web', label: 'WebSearch', description: 'Searches the web' },
  TodoWrite: {
    category: 'work',
    label: 'TodoWrite',
    description: 'Keeps a task list while working',
  },
  NotebookEdit: {
    category: 'work',
    label: 'NotebookEdit',
    description: 'Edits cells of a Jupyter notebook',
  },
};

const CUSTOM: Record<
  Exclude<
    (typeof hubTools)[number],
    | (typeof alwaysOnHubTools)[number]
    | (typeof libraryChangeHubTools)[number]
    | (typeof sshAccessHubTools)[number]
    | (typeof sshRequestHubTools)[number]
  >,
  Entry
> = {
  mcp__hub__read_board: {
    category: 'board',
    label: 'Board Read',
    description: 'Lists the task board cards the agent can see',
  },
  mcp__hub__read_task: {
    category: 'board',
    label: 'Board Read Task',
    description: 'Reads one card whole: its dependencies, checklist, notes and history',
  },
  mcp__hub__read_plan: {
    category: 'board',
    label: 'Board Read Plan',
    description:
      'Reads one plan whole, with its body, for a plan in a project the agent is attached to (by hand or through its org group)',
  },
  mcp__hub__accept_task: {
    category: 'board',
    label: 'Board Accept Task',
    description: 'Starts a queued card assigned to the agent',
  },
  mcp__hub__move_task: {
    category: 'board',
    label: 'Board Move Task',
    description: 'Moves a card to another status, where the move rules allow it',
  },
  mcp__hub__update_task: {
    category: 'board',
    label: 'Board Update Task',
    description: "Edits a card's fields, notes and checklist",
  },
  mcp__hub__create_task: {
    category: 'board',
    label: 'Board Create Task',
    description: 'Adds a card to the backlog',
  },
  mcp__hub__propose_notes_cleanup: {
    category: 'notes',
    label: 'Propose Notes Cleanup',
    description:
      "Proposes archiving, merging or narrowing the notes the agent loads, for the owner to approve; served only in a notes cleanup session the owner starts, never granted by the agent's tool list",
  },
  mcp__hub__read_archived_notes: {
    category: 'notes',
    label: 'Read Archived Notes',
    description:
      "Lists and reads the agent's own archived notes of its project and the global ones; the live note tools every agent has do not reach them",
  },
  mcp__hub__record_lesson: {
    category: 'board',
    label: 'Board Record Lesson',
    description: "Records a lesson from a plan's after action review, pending a lead's approval",
  },
  mcp__hub__read_aar_pack: {
    category: 'board',
    label: 'Board Read AAR Pack',
    description:
      "Reads a plan's after action review pack and questions, to learn why some plans execute better than others; for the plan's leader or a lead of it",
  },
  mcp__hub__submit_aar: {
    category: 'board',
    label: 'Board Submit AAR',
    description:
      "Stores a finished plan's after action review, every cause quoted from the pack; for the plan's leader or a lead of it",
  },
  mcp__hub__submit_verdict: {
    category: 'board',
    label: 'Board Submit Verdict',
    description:
      "Records a verifier session's pass or fail on the card it was launched to check; granted by the agent's verifier lens; the verifier session alone is also served read_task (that card only), pr_checks and ci_logs",
  },
  mcp__hub__report_understanding: {
    category: 'board',
    label: 'Board Report Understanding',
    description:
      "Logs the agent's restatement of an accepted card and its unclear points, and tells its dispatcher the points",
  },
  mcp__hub__suggest_hub_change: {
    category: 'hubSuggestions',
    label: 'Hub Suggest Change',
    description:
      "Tells the owner what change the hub's own code needs: a missing tool or feature, a bug, or a wrong tool description (not agent access, definitions, rules or runbooks); up to 5 open at a time, read on the Lessons page's Hub suggestions tab",
  },
  mcp__hub__mark_lesson_applied: {
    category: 'board',
    label: 'Board Mark Lesson Applied',
    description:
      'Marks an approved lesson applied once its change is made, when the owner sent the lesson to this agent',
  },
  mcp__hub__review_lesson: {
    category: 'board',
    label: 'Board Review Lesson',
    description: 'Approves or archives a lesson written by an agent this one leads',
  },
  mcp__hub__edit_plan: {
    category: 'planning',
    label: 'Plan Edit',
    description:
      "Edits a plan the agent leads, or whose leader it leads: every field but the owner's intent and the status",
  },
  mcp__hub__archive_plan: {
    category: 'planning',
    label: 'Plan Archive',
    description:
      'Cancels a plan the agent leads, or whose leader it leads, with a reason, once every card on it is closed',
  },
  mcp__hub__read_cancelled_plans: {
    category: 'planning',
    label: 'Plan Read Cancelled',
    description:
      'Lists the cancelled plans the task board read leaves out, with why each was cancelled',
  },
  mcp__hub__plan_revise_parent: {
    category: 'planning',
    label: 'Plan Revise Parent',
    description:
      "Reopens a strategic plan's answer that an experiment round proved wrong, and flags what was built on it",
  },
  mcp__hub__plan_start: {
    category: 'planning',
    label: 'Plan Start',
    description: 'Opens a guided planning session and asks its first question',
  },
  mcp__hub__plan_answer: {
    category: 'planning',
    label: 'Plan Answer',
    description: "Answers a planning session's question; a refused answer says why",
  },
  mcp__hub__plan_defer: {
    category: 'planning',
    label: 'Plan Defer',
    description: 'Skips the current planning question for now; it stays needed',
  },
  mcp__hub__plan_revisit: {
    category: 'planning',
    label: 'Plan Revisit',
    description: 'Reopens an earlier planning answer and the answers built on it',
  },
  mcp__hub__plan_abandon: {
    category: 'planning',
    label: 'Plan Abandon',
    description:
      'Ends a planning session without committing it, cancelling its open card and empty plan',
  },
  mcp__hub__plan_status: {
    category: 'planning',
    label: 'Plan Status',
    description: "Shows where a planning session is, or lists the agent's open ones",
  },
  mcp__hub__watch: {
    category: 'board',
    label: 'Board Watch',
    description: 'Watches a card or a plan, waking the agent on each status change',
  },
  mcp__hub__unwatch: {
    category: 'board',
    label: 'Board Unwatch',
    description: 'Stops watching a card or a plan',
  },
  mcp__hub__dispatch_agent: {
    category: 'hub',
    label: 'Org Dispatch',
    description: 'Starts another agent on a task in a project',
  },
  mcp__hub__list_agents: {
    category: 'hub',
    label: 'Org List',
    description: 'Lists the agents this one may dispatch, with what each is for and its projects',
  },
  mcp__hub__wait_for_agents: {
    category: 'hub',
    label: 'Org Wait',
    description: 'Waits for dispatched agents to finish and returns their results',
  },
  mcp__hub__agent_status: {
    category: 'hub',
    label: 'Org Status',
    description: 'Checks how a dispatched agent is doing',
  },
  mcp__hub__kill_agent: {
    category: 'hub',
    label: 'Org Kill',
    description:
      'Kills a dispatched agent and every agent below it: their runs and unread messages are dropped, no report goes up',
  },
  mcp__hub__stop_agent: {
    category: 'hub',
    label: 'Org Stop',
    description:
      'Interrupts a dispatched agent and every agent below it now and holds them; what waits is kept',
  },
  mcp__hub__pause_agent: {
    category: 'hub',
    label: 'Org Pause',
    description:
      'Holds a dispatched agent and every agent below it once their running tool call finishes, losing nothing',
  },
  mcp__hub__resume_agent: {
    category: 'hub',
    label: 'Org Resume',
    description:
      'Releases an agent hold on a dispatched agent and the agents below it; an owner hold stands',
  },
  mcp__hub__answer_agent: {
    category: 'hub',
    label: 'Org Answer',
    description: 'Answers a question a dispatched agent asked',
  },
  mcp__hub__ask_agent: {
    category: 'hub',
    label: 'Org Ask',
    description: 'Asks the agent that dispatched this one a question',
  },
  mcp__hub__ask_user_question: {
    category: 'hub',
    label: 'Hub Ask Owner',
    description:
      'Asks you a question in its own session and waits for your answer; only for an agent you talk to directly',
  },
  mcp__hub__consult_agent: {
    category: 'hub',
    label: 'Org Consult',
    description: 'Asks another agent a read-only question',
  },
  mcp__hub__change_project: {
    category: 'hub',
    label: 'Hub Change Project',
    description:
      "Moves this agent's own session to another project attached to it (by hand or through its org group), or to no project, from its next message",
  },
  mcp__hub__view_org: {
    category: 'library',
    label: 'Org View',
    description:
      'Reads the org chart: who may dispatch and consult whom, and what each agent is told',
  },
  mcp__hub__read_tools: {
    category: 'library',
    label: 'Library Read Tools',
    description:
      'Lists every tool the hub offers with its one-line description and how it is granted',
  },
  mcp__hub__read_agent: {
    category: 'library',
    label: 'Library Read Agent',
    description: "Reads the owner's agents: the list, or one agent's whole definition and settings",
  },
  mcp__hub__list_projects: {
    category: 'library',
    label: 'Library List Projects',
    description:
      "Lists the owner's projects: each one's id, description, whether it is ready and where it lives",
  },
  mcp__hub__read_role: {
    category: 'library',
    label: 'Library Read Role',
    description:
      "Reads the owner's roles: the list, or who holds one role and which rules and runbooks it carries",
  },
  mcp__hub__read_rule: {
    category: 'library',
    label: 'Library Read Rule',
    description: "Reads the owner's rules: the list, or one rule's whole text and trigger",
  },
  mcp__hub__read_runbook: {
    category: 'library',
    label: 'Library Read Runbook',
    description:
      "Reads the owner's runbooks: the list, or one runbook's whole text; a session that receives a runbook is served it without a tick",
  },
  mcp__hub__write_agent: {
    category: 'library',
    label: 'Library Write Agent',
    description: "Proposes a new agent or a change to one; it waits for the owner's approval",
  },
  mcp__hub__delete_agent: {
    category: 'library',
    label: 'Library Delete Agent',
    description: 'Proposes deleting an agent; nothing goes until the owner approves',
  },
  mcp__hub__delete_rule: {
    category: 'library',
    label: 'Library Delete Rule',
    description: 'Proposes deleting a rule; nothing goes until the owner approves',
  },
  mcp__hub__delete_runbook: {
    category: 'library',
    label: 'Library Delete Runbook',
    description: 'Proposes deleting a runbook; nothing goes until the owner approves',
  },
  mcp__hub__delete_role: {
    category: 'library',
    label: 'Library Delete Role',
    description: 'Proposes deleting a role; nothing goes until the owner approves',
  },
  mcp__hub__write_role: {
    category: 'library',
    label: 'Library Write Role',
    description: "Proposes a new role or a new name for one; it waits for the owner's approval",
  },
  mcp__hub__write_org: {
    category: 'library',
    label: 'Library Write Org Chart',
    description:
      "Proposes seats, lines and groups for the org chart, several as one request; it waits for the owner's approval",
  },
  mcp__hub__write_project: {
    category: 'library',
    label: 'Library Write Project',
    description:
      "Proposes a new one-line description for a project, nothing else; it waits for the owner's approval",
  },
  mcp__hub__write_rule: {
    category: 'library',
    label: 'Library Write Rule',
    description: "Proposes a new rule or a change to one; it waits for the owner's approval",
  },
  mcp__hub__write_runbook: {
    category: 'library',
    label: 'Library Write Runbook',
    description: "Proposes a new runbook or a change to one; it waits for the owner's approval",
  },
  mcp__hub__worktree_create: {
    category: 'git',
    label: 'Git Worktree Create',
    description:
      "Creates the session's own worktree on a branch, where it works from then on; the only way to change a project's files",
  },
  mcp__hub__worktree_status: {
    category: 'git',
    label: 'Git Worktree Status',
    description: "Shows the session's worktree: branch, unsaved commits, changes and pull request",
  },
  mcp__hub__worktree_remove: {
    category: 'git',
    label: 'Git Worktree Remove',
    description:
      "Removes the session's worktree; one holding unsaved work needs the owner's approval, unless the project auto-approves",
  },
  mcp__hub__git_status: {
    category: 'git',
    label: 'Git Status',
    description: "Lists the changes in the session's worktree",
  },
  mcp__hub__git_diff: {
    category: 'git',
    label: 'Git Diff',
    description: "Shows the worktree's unstaged, staged or since-base changes",
  },
  mcp__hub__git_log: {
    category: 'git',
    label: 'Git Log',
    description:
      "Lists the newest commits of the worktree's branch, optionally with their message bodies",
  },
  mcp__hub__git_show: {
    category: 'git',
    label: 'Git Show',
    description: "Shows one commit of the project's repository: its message, author, date and diff",
  },
  mcp__hub__git_read: {
    category: 'git',
    label: 'Git Read',
    description:
      "Reads a file, or lists a folder, of the project's repository at a branch, tag or commit, with no worktree",
  },
  mcp__hub__git_commit: {
    category: 'git',
    label: 'Git Commit',
    description: "Commits changes in the worktree, under the agent's name",
  },
  mcp__hub__git_push: {
    category: 'git',
    label: 'Git Push',
    description:
      "Pushes the worktree's branch to GitHub, never forced and never onto a default branch with commits (an empty repository gets the project's default branch first); needs the owner's approval, unless the project auto-approves",
  },
  mcp__hub__git_sync: {
    category: 'git',
    label: 'Git Sync',
    description:
      "Brings the base branch, or a branch you name that then becomes the base (from GitHub, or the hub's repository in a project without one), into the worktree's branch, reporting conflicts",
  },
  mcp__hub__git_merge: {
    category: 'git',
    label: 'Git Merge',
    description:
      "Merges the worktree's branch into the default branch of a project with no GitHub repository; needs the owner's approval, unless the project auto-approves",
  },
  mcp__hub__git_attach_github: {
    category: 'git',
    label: 'Git Attach GitHub',
    description:
      "Asks to give a project with no GitHub repository one; always waits for the owner's approval, and never pushes",
  },
  mcp__hub__pr_create: {
    category: 'git',
    label: 'GitHub PR Create',
    description:
      "Opens a pull request from the worktree's branch, or from any branch pushed to the project's repository, one per base branch; needs the owner's approval, unless the project auto-approves",
  },
  mcp__hub__pr_read: {
    category: 'git',
    label: 'GitHub PR Read',
    description: 'Reads a pull request with its reviews and comments',
  },
  mcp__hub__pr_comment: {
    category: 'git',
    label: 'GitHub PR Comment',
    description: 'Comments on a pull request',
  },
  mcp__hub__pr_update: {
    category: 'git',
    label: 'GitHub PR Update',
    description:
      "Changes the title, body or state of a pull request, or takes a draft out of draft: the worktree branch's own, or any pushed branch's",
  },
  mcp__hub__pr_merge: {
    category: 'git',
    label: 'GitHub PR Merge',
    description:
      "Merges the worktree's own pull request (the one into a named base when it has several) and cleans up the worktree, unless another pull request is open from the branch; needs the owner's approval, unless the project auto-approves",
  },
  mcp__hub__issue_read: {
    category: 'git',
    label: 'GitHub Issue Read',
    description: 'Reads an issue with its comments',
  },
  mcp__hub__issue_list: {
    category: 'git',
    label: 'GitHub Issue List',
    description: "Lists the repository's issues",
  },
  mcp__hub__issue_comment: {
    category: 'git',
    label: 'GitHub Issue Comment',
    description: 'Comments on an issue',
  },
  mcp__hub__issue_create: {
    category: 'git',
    label: 'GitHub Issue Create',
    description: "Opens an issue; needs the owner's approval, unless the project auto-approves",
  },
  mcp__hub__pr_checks: {
    category: 'git',
    label: 'GitHub PR Checks',
    description:
      "Shows pass, fail or pending for every CI check of a branch's pull request: the worktree's own, or any pushed branch's",
  },
  mcp__hub__ci_logs: {
    category: 'git',
    label: 'GitHub CI Logs',
    description:
      "Reads a failing Actions job's log of a branch's pull request, trimmed to the failing step",
  },
  mcp__hub__wait_for_checks: {
    category: 'git',
    label: 'GitHub Wait For Checks',
    description:
      "Waits until a branch's pull request checks finish: the worktree's own, or any pushed branch's",
  },
  mcp__hub__ci_rerun_failed: {
    category: 'git',
    label: 'GitHub CI Rerun Failed',
    description:
      "Reruns the failed Actions jobs of a branch's pull request: the worktree's own, or any pushed branch's",
  },
  mcp__hub__pr_list: {
    category: 'git',
    label: 'GitHub PR List',
    description:
      "Lists the repository's pull requests, filtered by state, base branch and author, each with whether it conflicts with its base",
  },
  mcp__hub__pr_diff: {
    category: 'git',
    label: 'GitHub PR Diff',
    description:
      "Shows any pull request's changed files and diff by number, with an optional path filter",
  },
  mcp__hub__ci_runs: {
    category: 'git',
    label: 'GitHub CI Runs',
    description:
      'Lists the workflow runs of any branch, a pull request branch or not, with their jobs and outcomes',
  },
  mcp__hub__workflow_dispatch: {
    category: 'git',
    label: 'GitHub Workflow Dispatch',
    description:
      "Starts a GitHub Actions workflow that has a workflow_dispatch trigger, on a branch; needs the owner's approval, unless the project lets it run at once",
  },
  mcp__hub__recon: {
    category: 'git',
    label: 'Recon',
    description:
      "Reads the project's code at its default branch's commit, by file, folder or search, and returns citations pinned to that commit; read-only",
  },
  mcp__hub__services_status: {
    category: 'services',
    label: 'Services Status',
    description:
      "Shows the databases and caches the session's project attaches: state, databases, variable names and failures, never a password",
  },
  mcp__hub__services_start: {
    category: 'services',
    label: 'Services Start',
    description:
      "Starts the session's project's stopped or failed services and waits for them; stops, wipes and attaching stay with the owner",
  },
};

const groupsOf = (source: ToolGroup['source'], tools: Record<string, Entry>): Array<ToolGroup> =>
  toolCategory.flatMap((category) => {
    const names = Object.keys(tools)
      .filter((name) => tools[name]?.category === category)
      .sort((a, b) => (a < b ? -1 : 1));
    return names.length === 0
      ? []
      : [
          {
            source,
            category,
            label: LABELS[category],
            tools: names.map((name) => ({
              name,
              label: tools[name]?.label ?? name,
              description: tools[name]?.description ?? '',
            })),
          },
        ];
  });

// Built-in first, then custom; each in category order. A category with no tool has no group.
export const toolCatalog = (): ToolCatalog => ({
  groups: [...groupsOf('builtin', BUILTIN), ...groupsOf('custom', CUSTOM)],
});
