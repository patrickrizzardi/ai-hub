import type { QueryClient } from '@tanstack/react-query';
import type { WorktreeView } from '@shared/validation/Worktree';

import { swapArtifact } from '../../artifacts/api/cache';
import { applyBoardPush } from '../../board/api/cache';
import { swapEditor, swapPublish } from '../../editor/api/cache';
import { applyPushedEntry } from '../../inbox/api/cache';
import { swapNote } from '../../notes/api/cache';
import type { Agent, AgentDetailView, Project, Role, RowUpdated, Rule, Runbook } from './types';

/** Every key the Library caches under; one place, so a swap and a fetch never disagree. */
export const libraryKeys = {
  all: ['library'] as const,
  agents: ['library', 'agents'] as const,
  agent: (id: number) => ['library', 'agent', id] as const,
  /**
   * The text behind an agent's prompt budget. It sits under the agent's own key on purpose: every
   * change that re-reads an agent's detail (a save, a "row updated" for the agent or for a rule or
   * runbook it holds, a deleted item, a reconnect) matches this key by prefix and re-reads the
   * text with it, so the text never outlives the breakdown it belongs to.
   */
  agentPrompt: (id: number) => ['library', 'agent', id, 'prompt'] as const,
  agentDetails: ['library', 'agent'] as const,
  rules: ['library', 'rules'] as const,
  runbooks: ['library', 'runbooks'] as const,
  itemAgentsAll: ['library', 'itemAgents'] as const,
  itemAgents: (kind: 'rule' | 'runbook', id: number) =>
    ['library', 'itemAgents', kind, id] as const,
  roles: ['library', 'roles'] as const,
  tools: ['library', 'tools'] as const,
  projects: ['library', 'projects'] as const,
  /** The worktrees the hub kept because they hold unsaved work (GET /worktrees?status=needsAttention). */
  keptWorktrees: ['library', 'keptWorktrees'] as const,
  /** Every live worktree (GET /worktrees): the Editor section's worktree picker. */
  liveWorktrees: ['library', 'liveWorktrees'] as const,
  /** One project's own rules or runbooks, read fresh (GET /rules?projectId=) before it is removed. */
  projectItems: (kind: 'rules' | 'runbooks', projectId: number) =>
    ['library', 'projectItems', kind, projectId] as const,
  joinPreview: (roleId: number, kind: 'rule' | 'runbook', itemId: number | null) =>
    ['library', 'joinPreview', roleId, kind, itemId] as const,
  deleteImpact: (roleId: number) => ['library', 'deleteImpact', roleId] as const,
  bulkPreview: (body: unknown) => ['library', 'bulkPreview', body] as const,
  bulkItemRolesPreview: (kind: 'rule' | 'runbook', body: unknown) =>
    ['library', 'bulkItemRolesPreview', kind, body] as const,
};

/** Puts `row` into a cached list in place of the row with its id, or at the end when it is new. */
export const upsertRow = <Row extends { id: number }>(
  list: ReadonlyArray<Row> | undefined,
  row: Row,
): Array<Row> | undefined => {
  if (list === undefined) {
    return undefined;
  }
  return list.some((item) => item.id === row.id)
    ? list.map((item) => (item.id === row.id ? row : item))
    : [...list, row];
};

/**
 * Whether `incoming` may replace `held`, a copy of the same row: only when it was written at the
 * same moment or later. A save's response and a "row updated" push for one row travel separately
 * and can arrive in either order (a project's POST answers 'cloning' and its clone's 'failed' push
 * can overtake it), so the later write wins whichever lands last. Equal times replace: a count the
 * server measures after a save leaves `updatedAt` where the save put it (tokenCounts.ts) and must
 * still land.
 */
export const isSameOrLater = (
  held: { readonly updatedAt: string },
  incoming: { readonly updatedAt: string },
): boolean => Date.parse(incoming.updatedAt) >= Date.parse(held.updatedAt);

/**
 * `upsertRow` for rows the server stamps with `updatedAt`: a row older than the cached copy of its
 * id is dropped (`isSameOrLater`), so a late response never puts back what a push already moved on
 * from. Every Library row kind (agent, rule, runbook, role, project) is swapped in through this.
 */
export const upsertLatestRow = <Row extends { id: number; updatedAt: string }>(
  list: ReadonlyArray<Row> | undefined,
  row: Row,
): Array<Row> | undefined => {
  const held = list?.find((item) => item.id === row.id);
  return held === undefined || isSameOrLater(held, row) ? upsertRow(list, row) : list?.slice();
};

export const removeRow = <Row extends { id: number }>(
  list: ReadonlyArray<Row> | undefined,
  id: number,
): Array<Row> | undefined => list?.filter((item) => item.id !== id);

/**
 * Swaps a saved agent's row into the list, and into its detail's own fields. The detail's groups
 * and context breakdown are computed by the server from every library row, so they are marked
 * stale and re-read: the row alone cannot say how the agent's tabs regroup.
 */
export const swapAgent = async (client: QueryClient, agent: Agent): Promise<void> => {
  // a list fetch that began before the save would land after the swap and put the older row back
  await client.cancelQueries({ queryKey: libraryKeys.agents });
  client.setQueryData<Array<Agent>>(libraryKeys.agents, (list) => upsertLatestRow(list, agent));
  client.setQueryData<AgentDetailView>(libraryKeys.agent(agent.id), (detail) =>
    detail === undefined || !isSameOrLater(detail, agent) ? detail : { ...detail, ...agent },
  );
  await client.invalidateQueries({ queryKey: libraryKeys.agent(agent.id) });
};

/**
 * Who gets a rule or runbook is worked out by the server from every agent, so a change to an agent
 * (its roles, its attachments, its exclusions, or its deletion) makes every item's agent list and
 * `agentCount` stale: they are re-read, never recomputed here.
 */
export const refreshItemUsage = async (client: QueryClient): Promise<void> => {
  await Promise.all(
    [libraryKeys.rules, libraryKeys.runbooks, libraryKeys.itemAgentsAll].map(async (queryKey) =>
      client.invalidateQueries({ queryKey }),
    ),
  );
};

/**
 * What a bulk save (PUT /agents/bulk) answered: every changed agent swapped in, then the agents list
 * and every item's users re-read. The list is re-read because a change to only an agent's links
 * (its projects, roles, rules or runbooks) leaves its `updatedAt` as it was, so a push of the older
 * copy stamped with the same moment passes `isSameOrLater` and could put the old links back.
 */
export const applyBulkSaved = async (
  client: QueryClient,
  agents: ReadonlyArray<Agent>,
): Promise<void> => {
  await Promise.all(agents.map(async (agent) => swapAgent(client, agent)));
  await Promise.all([
    client.invalidateQueries({ queryKey: libraryKeys.agents }),
    refreshItemUsage(client),
  ]);
};

/**
 * An agent the server deleted: out of the list, and out of every item's users. Its own detail is
 * left to expire rather than removed: an editor still open on it would re-read the gone row the
 * moment the query vanished, and nothing opens a deleted id again.
 */
export const dropAgent = async (client: QueryClient, id: number): Promise<void> => {
  client.setQueryData<Array<Agent>>(libraryKeys.agents, (list) => removeRow(list, id));
  await refreshItemUsage(client);
};

/**
 * A rule or runbook the server deleted: out of its list, and out of every agent that had it, whose
 * row, groups and prompt totals are re-read. Its own users list is left to expire, as an agent's
 * detail is (`dropAgent`).
 */
export const dropItem = async (
  client: QueryClient,
  kind: 'rule' | 'runbook',
  id: number,
): Promise<void> => {
  if (kind === 'rule') {
    client.setQueryData<Array<Rule>>(libraryKeys.rules, (list) => removeRow(list, id));
  } else {
    client.setQueryData<Array<Runbook>>(libraryKeys.runbooks, (list) => removeRow(list, id));
  }
  await Promise.all(
    [libraryKeys.agents, libraryKeys.agentDetails].map(async (queryKey) =>
      client.invalidateQueries({ queryKey }),
    ),
  );
};

export const swapRule = (client: QueryClient, rule: Rule): void => {
  client.setQueryData<Array<Rule>>(libraryKeys.rules, (list) => upsertLatestRow(list, rule));
};

export const swapRunbook = (client: QueryClient, runbook: Runbook): void => {
  client.setQueryData<Array<Runbook>>(libraryKeys.runbooks, (list) =>
    upsertLatestRow(list, runbook),
  );
};

export const swapProject = (client: QueryClient, project: Project): void => {
  client.setQueryData<Array<Project>>(libraryKeys.projects, (list) =>
    upsertLatestRow(list, project),
  );
};

/**
 * A worktree the hub changed (the reconcile pass keeping one for the owner, or removing it): in the
 * kept list while it is needsAttention, and in the live list while it is active or needsAttention,
 * out of each once it is anything else.
 */
export const swapWorktree = (client: QueryClient, worktree: WorktreeView): void => {
  client.setQueryData<Array<WorktreeView>>(libraryKeys.keptWorktrees, (list) =>
    worktree.status === 'needsAttention'
      ? upsertLatestRow(list, worktree)
      : removeRow(list, worktree.id),
  );
  client.setQueryData<Array<WorktreeView>>(libraryKeys.liveWorktrees, (list) =>
    worktree.status === 'active' || worktree.status === 'needsAttention'
      ? upsertLatestRow(list, worktree)
      : removeRow(list, worktree.id),
  );
};

export const swapRole = (client: QueryClient, role: Role): void => {
  client.setQueryData<Array<Role>>(libraryKeys.roles, (list) => upsertLatestRow(list, role));
};

/**
 * The kinds other parts of the client own: the sessions page owns session rows, the top bar the
 * plan meters, the Inbox's socket the pushed org chart and the lessons, and the Secrets socket the
 * secrets and the accounts, the Services socket the services' rows (instances, settings,
 * attachments), and the toolchains socket the toolchains' rows (a toolchain's, a project's picks),
 * and the sessions page the questions agents ask you in their sessions, and the Inbox socket the
 * notes cleanup proposals, and the Lessons page the hub suggestions.
 * The library holds none of them.
 */
const elsewhereKinds = [
  'session',
  'planLimits',
  'orgChart',
  'lesson',
  'planReview',
  'hubSuggestion',
  'planReview',
  'secret',
  'account',
  'serviceInstance',
  'serviceSettings',
  'services',
  'serviceAttachment',
  'serviceAttachmentRemoved',
  'serviceInstanceRemoved',
  'toolchain',
  'projectToolchains',
  'question',
  'noteCleanup',
  // the server command log's page owns its rows (not built yet; the log reloads over GET)
  'hostCommand',
  'hostCommandOutput',
  // the server and SSH access pages own their rows (not built yet; they reload over GET)
  'sshAccess',
  'server',
  // the MCP servers page and the agents' MCP tab read the list the MCP socket keeps (features/mcpServers)
  'mcpServer',
  // the Pause all bar owns its state (features/pauseAll; it reloads over GET /pause-all)
  'pauseAll',
  // the Backups page owns its row (features/backup; it reloads over GET /backup)
  'backup',
  // the Scheduler's jobs and runs: the Inbox socket keeps them (features/scheduler/api/cache.ts)
  'scheduledJob',
  'scheduledJobRemoved',
  'scheduledRun',
  // the pull lists' verdicts and rows: the app shell's own socket keeps them (features/pulls/api/usePullVerdictSocket.ts)
  'pullVerdict',
  'pull',
  'reaction',
  'walkthrough',
] as const;

type ElsewhereKind = (typeof elsewhereKinds)[number];

const isElsewhere = (
  message: RowUpdated,
): message is Extract<RowUpdated, { kind: ElsewhereKind }> =>
  (elsewhereKinds as ReadonlyArray<string>).includes(message.kind);

/**
 * A row the server changed after its save (a token count measured seconds later): swap it in.
 * A rule's or runbook's counts feed every agent's figures, so open agent details re-read.
 */
export const applyRowUpdated = async (client: QueryClient, message: RowUpdated): Promise<void> => {
  if (isElsewhere(message)) {
    return;
  }
  switch (message.kind) {
    case 'agent':
      await swapAgent(client, message.row);
      break;
    case 'rule':
      swapRule(client, message.row);
      await client.invalidateQueries({ queryKey: libraryKeys.agentDetails });
      break;
    case 'runbook':
      swapRunbook(client, message.row);
      await client.invalidateQueries({ queryKey: libraryKeys.agentDetails });
      break;
    case 'role':
      swapRole(client, message.row);
      break;
    case 'note':
      swapNote(client, message.row);
      break;
    case 'project':
      swapProject(client, message.row);
      break;
    case 'worktree':
      // the Projects page's Git section lists the ones the hub kept, its Editor the live ones
      swapWorktree(client, message.row);
      break;
    case 'worktreePublish':
      swapPublish(client, message.row);
      break;
    case 'editor':
      // the Projects page's Editor section; its page holds this socket, so no socket of its own
      swapEditor(client, message.row);
      break;
    case 'artifact':
      // the Artifacts page's list; an open canvas of it reads the artifact again
      swapArtifact(client, message.row);
      break;
    case 'libraryChange':
      // the Inbox owns the requests agents propose; every socket hands them over so none misses one
      applyPushedEntry(client, message.row);
      break;
    case 'task':
    case 'taskTodo':
    case 'taskTodoRemoved':
    case 'boardPlan':
      // the board owns its cards, steps and plans; every socket hands them over so none misses one
      applyBoardPush(client, message);
      break;
    default:
      // unreachable while every library kind has a case: the guard above took the rest
      break;
  }
};
