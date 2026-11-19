import type { AgentNode } from '@/components/ui/AgentTree';

import type { SessionView } from '../api/types';

/** What the Agents panel's filter row offers: every agent, only the unsettled ones, or only the stopped ones. */
export type AgentFilter = 'all' | 'running' | 'done';

export const agentFilters: ReadonlyArray<AgentFilter> = ['all', 'running', 'done'];

/** How a row takes part in a filtered tree: it matches, or it only holds the tree together. */
export type RowRole = 'match' | 'context';

type FilterFields = Pick<
  SessionView,
  'id' | 'parentSessionId' | 'state' | 'pause' | 'lastOutcome' | 'mode'
>;

/** A session that has never run: idle, not paused, no outcome. It shows under All only. */
const neverRan = (session: FilterFields): boolean =>
  session.state === 'idle' && session.pause === 'none' && session.lastOutcome === null;

/**
 * No longer working: idle, not paused, with an outcome, and not a back brief waiting for approval
 * (that one waits on Chief, so it is still running as far as the filter goes; `agentStatus` and
 * `stepLine` use the same condition).
 */
const isDone = (session: FilterFields): boolean =>
  session.state === 'idle' &&
  session.pause === 'none' &&
  session.lastOutcome !== null &&
  !(session.mode === 'brief' && session.lastOutcome === 'finished');

const matches = (session: FilterFields, filter: AgentFilter): boolean => {
  if (filter === 'all') {
    return true;
  }
  const done = isDone(session);
  return filter === 'done' ? done : !done && !neverRan(session);
};

/**
 * Which rows of the tree show under `filter`, and as what: `match` for a row that passes the
 * filter, `context` for an ancestor of a match that does not pass, kept so the tree keeps its shape.
 * The root (the first entry) always shows. A row that is neither is left out of the map.
 * Under `all` every row is a match. O(n) time and memory: one pass up each match's parent chain,
 * stopped at the first ancestor already seen.
 */
export const filterTree = (
  tree: ReadonlyArray<FilterFields>,
  filter: AgentFilter,
): ReadonlyMap<string, RowRole> => {
  const roles = new Map<string, RowRole>();
  const [root] = tree;
  if (root === undefined) {
    return roles;
  }
  const byId = new Map(tree.map((entry) => [entry.id, entry]));
  // the same parent rule the tree is drawn by (present.ts): a parent that is not in the tree makes the row the root's child
  const parentOf = (entry: FilterFields): FilterFields | undefined =>
    entry.id === root.id
      ? undefined
      : ((entry.parentSessionId === null ? undefined : byId.get(entry.parentSessionId)) ?? root);
  for (const entry of tree) {
    if (matches(entry, filter)) {
      roles.set(entry.id, 'match');
    }
  }
  for (const entry of tree) {
    if (roles.get(entry.id) !== 'match') {
      continue;
    }
    let ancestor = parentOf(entry);
    while (ancestor !== undefined && !roles.has(ancestor.id)) {
      roles.set(ancestor.id, 'context');
      ancestor = parentOf(ancestor);
    }
  }
  if (!roles.has(root.id)) {
    roles.set(root.id, 'context');
  }
  return roles;
};

/** Whether any row passes the filter itself, as opposed to the root standing alone as context. */
export const hasMatch = (roles: ReadonlyMap<string, RowRole>): boolean =>
  [...roles.values()].includes('match');

/** The rows `roles` lets through, in their order, each context row flagged. */
export const visibleNodes = (
  nodes: ReadonlyArray<AgentNode>,
  roles: ReadonlyMap<string, RowRole>,
): Array<AgentNode> =>
  nodes.flatMap((node) => {
    const role = roles.get(node.id);
    if (role === undefined) {
      return [];
    }
    return [role === 'context' ? { ...node, context: true } : node];
  });

const storageKey = 'agentPane.filter';

/** The filter this browser last chose; a missing, unknown or unreadable value is `all`. */
export const readFilter = (): AgentFilter => {
  try {
    const stored = window.localStorage.getItem(storageKey);
    return agentFilters.find((filter) => filter === stored) ?? 'all';
  } catch {
    return 'all';
  }
};

/** Remembers the choice in this browser; storage that refuses only means the choice is not kept. */
export const writeFilter = (filter: AgentFilter): void => {
  try {
    window.localStorage.setItem(storageKey, filter);
  } catch {
    // kept for this page only
  }
};
