import type { MapEntry, PickerEntry } from './types';

// The worktree, git, pull request, issue and CI tools, and recon.
export const GIT_TOOLS = {
  mcp__hub__worktree_create: {
    category: 'git',
    label: 'Git Worktree Create',
    description:
      "Creates the session's own worktree on a branch, where it works from then on; the only way to change a project's files. With pull, a read-only worktree at an open pull request's head, a fork's included, to review it",
    useFor:
      'use for creating your own worktree on a branch, or a read-only one of a pull request to review',
    lookAlikes: [],
  },
  mcp__hub__worktree_status: {
    category: 'git',
    label: 'Git Worktree Status',
    description: "Shows the session's worktree: branch, unsaved commits, changes and pull request",
    useFor: 'use for worktree state, branch, PR and removal status',
    lookAlikes: [{ notFor: 'changed paths', instead: ['git_status'] }],
  },
  mcp__hub__worktree_remove: {
    category: 'git',
    label: 'Git Worktree Remove',
    description:
      "Removes the session's worktree; one holding unsaved work needs the owner's approval, unless the project auto-approves",
    useFor: 'use for removing your worktree',
    lookAlikes: [],
  },
  mcp__hub__git_status: {
    category: 'git',
    label: 'Git Status',
    description: "Lists the changes in the session's worktree",
    useFor: 'use for changed paths in your worktree',
    lookAlikes: [{ notFor: 'worktree state, PR or removal status', instead: ['worktree_status'] }],
  },
  mcp__hub__git_diff: {
    category: 'git',
    label: 'Git Diff',
    description: "Shows the worktree's unstaged, staged or since-base changes",
    useFor: 'use for uncommitted or branch-vs-base changes',
    lookAlikes: [
      { notFor: 'one commit', instead: ['git_show'] },
      { notFor: 'any PR by number', instead: ['pr_diff'] },
    ],
  },
  mcp__hub__git_log: {
    category: 'git',
    label: 'Git Log',
    description:
      "Lists the newest commits of the worktree's branch, optionally with their message bodies",
    useFor: "use for listing a branch's newest commits",
    lookAlikes: [{ notFor: 'one commit whole', instead: ['git_show'] }],
  },
  mcp__hub__git_show: {
    category: 'git',
    label: 'Git Show',
    description: "Shows one commit of the project's repository: its message, author, date and diff",
    useFor: 'use for one commit whole',
    lookAlikes: [
      { notFor: 'uncommitted changes', instead: ['git_diff'] },
      { notFor: 'listing commits', instead: ['git_log'] },
    ],
  },
  mcp__hub__git_read: {
    category: 'git',
    label: 'Git Read',
    description:
      "Reads a file, or lists a folder, of the project's repository at a branch, tag or commit, with no worktree",
    useFor: 'use for a committed file at any ref',
    lookAlikes: [
      { notFor: 'working files', instead: ['Read'] },
      { notFor: 'default-branch code with citations', instead: ['recon'] },
    ],
  },
  mcp__hub__git_commit: {
    category: 'git',
    label: 'Git Commit',
    description: "Commits changes in the worktree, under the agent's name",
    useFor: 'use for committing worktree changes under your name',
    lookAlikes: [],
  },
  mcp__hub__git_push: {
    category: 'git',
    label: 'Git Push',
    description:
      "Pushes the worktree's branch to GitHub, never forced and never onto a default branch with commits (an empty repository gets the project's default branch first); needs the owner's approval, unless the project auto-approves",
    useFor: 'use for sending your branch to GitHub',
    lookAlikes: [{ notFor: 'a project without GitHub', instead: ['git_merge'] }],
  },
  mcp__hub__git_sync: {
    category: 'git',
    label: 'Git Sync',
    description:
      "Brings the base branch, or a branch you name that then becomes the base (from GitHub, or the hub's repository in a project without one), into the worktree's branch, reporting conflicts",
    useFor: 'use for bringing the base branch, or another branch you name, into yours',
    lookAlikes: [{ notFor: 'landing yours on default', instead: ['git_merge'] }],
  },
  mcp__hub__git_merge: {
    category: 'git',
    label: 'Git Merge',
    description:
      "Merges the worktree's branch into the default branch of a project with no GitHub repository; needs the owner's approval, unless the project auto-approves",
    useFor: 'use for landing your branch without GitHub',
    lookAlikes: [
      { notFor: 'a GitHub project', instead: ['git_push', 'pr_merge'] },
      { notFor: 'base into yours', instead: ['git_sync'] },
    ],
  },
  mcp__hub__git_attach_github: {
    category: 'git',
    label: 'Git Attach GitHub',
    description:
      "Asks to give a project with no GitHub repository one; always waits for the owner's approval, and never pushes",
    useFor: 'use for asking to give a project without GitHub a repository',
    lookAlikes: [],
  },
  mcp__hub__pr_create: {
    category: 'git',
    label: 'GitHub PR Create',
    description:
      "Opens a pull request from the worktree's branch, or from any branch pushed to the project's repository, one per base branch, as a draft unless draft is false (the hub never merges a draft); needs the owner's approval, unless the project auto-approves",
    useFor: 'use for opening a pull request',
    lookAlikes: [],
  },
  mcp__hub__pr_read: {
    category: 'git',
    label: 'GitHub PR Read',
    description: 'Reads a pull request with its reviews and comments',
    useFor: "use for a PR's state, reviews and comments",
    lookAlikes: [
      { notFor: 'its changed files', instead: ['pr_diff'] },
      { notFor: 'its undriven front-end features', instead: ['pr_proof'] },
    ],
  },
  mcp__hub__pr_comment: {
    category: 'git',
    label: 'GitHub PR Comment',
    description: 'Comments on a pull request',
    useFor: 'use for adding a comment on a PR',
    lookAlikes: [
      { notFor: 'changing title, body or state', instead: ['pr_update'] },
      { notFor: 'an issue', instead: ['issue_comment'] },
    ],
  },
  mcp__hub__pr_update: {
    category: 'git',
    label: 'GitHub PR Update',
    description:
      "Changes the title, body or state of a pull request, or takes a draft out of draft: the worktree branch's own, or any pushed branch's",
    useFor: "use for changing a PR's title, body or state",
    lookAlikes: [{ notFor: 'a comment', instead: ['pr_comment'] }],
  },
  mcp__hub__pr_merge: {
    category: 'git',
    label: 'GitHub PR Merge',
    description:
      "Merges the worktree's own pull request (the one into a named base when it has several) and cleans up the worktree, unless another pull request is open from the branch; needs the owner's approval, unless the project auto-approves",
    useFor: 'use for merging your own PR on GitHub',
    lookAlikes: [{ notFor: 'a project without GitHub', instead: ['git_merge'] }],
  },
  mcp__hub__issue_read: {
    category: 'git',
    label: 'GitHub Issue Read',
    description: 'Reads an issue with its comments',
    useFor: 'use for one issue with its comments',
    lookAlikes: [],
  },
  mcp__hub__issue_list: {
    category: 'git',
    label: 'GitHub Issue List',
    description: "Lists the repository's issues",
    useFor: "use for listing the repository's issues",
    lookAlikes: [{ notFor: 'PRs', instead: ['pr_list'] }],
  },
  mcp__hub__issue_comment: {
    category: 'git',
    label: 'GitHub Issue Comment',
    description: 'Comments on an issue',
    useFor: 'use for adding a comment on an issue',
    lookAlikes: [{ notFor: 'a PR', instead: ['pr_comment'] }],
  },
  mcp__hub__issue_create: {
    category: 'git',
    label: 'GitHub Issue Create',
    description: "Opens an issue; needs the owner's approval, unless the project auto-approves",
    useFor: 'use for a GitHub issue',
    lookAlikes: [
      { notFor: 'a board card', instead: ['create_task'] },
      { notFor: 'a hub code change', instead: ['suggest_hub_change'] },
    ],
  },
  mcp__hub__pr_checks: {
    category: 'git',
    label: 'GitHub PR Checks',
    description:
      "Shows pass, fail or pending for every CI check of a branch's pull request: the worktree's own, or any pushed branch's",
    useFor: "use for a PR's checks now",
    lookAlikes: [
      { notFor: 'waiting', instead: ['wait_for_checks'] },
      { notFor: "one job's log", instead: ['ci_logs'] },
      { notFor: "other branches' runs", instead: ['ci_runs'] },
    ],
  },
  mcp__hub__pr_proof: {
    category: 'git',
    label: 'GitHub PR Proof',
    description:
      'Shows whether the merge gate holds a pull request on front-end proof, and every touched feature-map entry with its routes, files and the drives that proved it',
    useFor: "use for a PR's undriven front-end features now",
    lookAlikes: [{ notFor: 'whether it can merge', instead: ['pr_read'] }],
  },
  mcp__hub__ci_logs: {
    category: 'git',
    label: 'GitHub CI Logs',
    description:
      "Reads an Actions job's log of the project's repository, a pull request's or a deploy's, trimmed to the failing step",
    useFor: "use for one failing job's log",
    lookAlikes: [
      { notFor: "every check's status", instead: ['pr_checks'] },
      { notFor: 'the list of runs', instead: ['ci_runs'] },
    ],
  },
  mcp__hub__wait_for_checks: {
    category: 'git',
    label: 'GitHub Wait For Checks',
    description:
      "Waits until a branch's pull request checks finish: the worktree's own, or any pushed branch's",
    useFor: 'use for blocking until PR checks finish',
    lookAlikes: [
      { notFor: 'a snapshot', instead: ['pr_checks'] },
      { notFor: 'agent runs', instead: ['wait_for_agents'] },
      { notFor: 'a run', instead: ['wait_for_run'] },
    ],
  },
  mcp__hub__wait_for_run: {
    category: 'git',
    label: 'GitHub Wait For Run',
    description:
      "Waits until one Actions run of the project's repository ends, named by run id or by workflow and branch, and shows its conclusion and, on a failure, the failing step's log tail",
    useFor: 'use for blocking until one Actions run ends',
    lookAlikes: [
      { notFor: "a pull request's checks", instead: ['wait_for_checks'] },
      { notFor: 'being told later', instead: ['watch_run'] },
    ],
  },
  mcp__hub__watch_run: {
    category: 'git',
    label: 'GitHub Watch Run',
    description:
      "Watches one Actions run of the project's repository, named by run id or by workflow and branch, and sends you a hub message when it ends, success or failure, even after a hub restart",
    useFor: 'use for a message when a run ends',
    lookAlikes: [{ notFor: 'blocking until it ends', instead: ['wait_for_run'] }],
  },
  mcp__hub__ci_rerun_failed: {
    category: 'git',
    label: 'GitHub CI Rerun Failed',
    description:
      "Reruns the failed Actions jobs of a branch's pull request: the worktree's own, or any pushed branch's",
    useFor: 'use for rerunning failed jobs of a PR',
    lookAlikes: [{ notFor: 'starting a new run', instead: ['workflow_dispatch'] }],
  },
  mcp__hub__pr_list: {
    category: 'git',
    label: 'GitHub PR List',
    description:
      "Lists the repository's pull requests, filtered by state, base branch and author, each with whether it conflicts with its base",
    useFor: "use for listing the repository's PRs",
    lookAlikes: [{ notFor: 'issues', instead: ['issue_list'] }],
  },
  mcp__hub__pr_diff: {
    category: 'git',
    label: 'GitHub PR Diff',
    description:
      "Shows any pull request's changed files and diff by number, with an optional path filter",
    useFor: "use for any PR's files by number",
    lookAlikes: [
      { notFor: 'its reviews', instead: ['pr_read'] },
      { notFor: 'your branch against base', instead: ['git_diff'] },
    ],
  },
  mcp__hub__ci_runs: {
    category: 'git',
    label: 'GitHub CI Runs',
    description:
      'Lists the workflow runs of any branch, a pull request branch or not, with their jobs and outcomes',
    useFor: 'use for workflow runs on any branch',
    lookAlikes: [
      { notFor: "a PR's checks", instead: ['pr_checks'] },
      { notFor: "one job's log", instead: ['ci_logs'] },
    ],
  },
  mcp__hub__workflow_dispatch: {
    category: 'git',
    label: 'GitHub Workflow Dispatch',
    description:
      "Starts a GitHub Actions workflow that has a workflow_dispatch trigger, on a branch; needs the owner's approval, unless the project lets it run at once",
    useFor: 'use for starting a workflow run',
    lookAlikes: [{ notFor: 'rerunning failed jobs', instead: ['ci_rerun_failed'] }],
  },
  mcp__hub__recon: {
    category: 'git',
    label: 'Recon',
    description:
      "Reads the project's code at its default branch's commit, by file, folder or search, and returns citations pinned to that commit; read-only",
    useFor: "use for the project's default-branch code with citations",
    lookAlikes: [
      { notFor: 'a file at any ref', instead: ['git_read'] },
      { notFor: 'local files', instead: ['Read'] },
    ],
  },
} satisfies Record<string, MapEntry | PickerEntry>;
