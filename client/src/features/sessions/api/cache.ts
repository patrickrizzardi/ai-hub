import type { QueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import type { SessionTreeEntry, SessionView } from './types';

/** Every key the Sessions page caches under; one place, so a swap and a fetch never disagree. */
export const sessionKeys = {
  all: ['sessions'] as const,
  list: ['sessions', 'list'] as const,
  /** Every session the user has, dispatched ones included: the org chart's Running view reads it. */
  every: ['sessions', 'every'] as const,
  session: (id: string) => ['sessions', 'one', id] as const,
  tree: (id: string) => ['sessions', 'tree', id] as const,
  trees: ['sessions', 'tree'] as const,
  transcript: (id: string) => ['sessions', 'transcript', id] as const,
  handoverReceivers: (id: string) => ['sessions', 'handover-receivers', id] as const,
};

/**
 * Puts a pushed session row (rowUpdated, kind session) into every cache that shows it, in place of
 * what is there and with no refetch: the top-level list when it is a top-level session, the list
 * of every session, its own entry, and each cached tree that holds it. A session new to a tree (a dispatch just made) is
 * added to the tree of the session that dispatched it, after the rows already there, which is
 * the order a dispatch creates them in (GET /sessions/:id/tree lists the rest by creation).
 */
export const swapSession = (client: QueryClient, entry: SessionTreeEntry): void => {
  // a session the owner handed over has a parent now, and stays in the owner's own list
  if (entry.parentSessionId === null || entry.handedTo !== null) {
    client.setQueryData<Array<SessionView>>(sessionKeys.list, (list) => {
      if (list === undefined) {
        return undefined;
      }
      return list.some((row) => row.id === entry.id)
        ? list.map((row) => (row.id === entry.id ? entry : row))
        : [...list, entry];
    });
  }
  client.setQueryData<Array<SessionView>>(sessionKeys.every, (list) => {
    if (list === undefined) {
      return undefined;
    }
    return list.some((row) => row.id === entry.id)
      ? list.map((row) => (row.id === entry.id ? entry : row))
      : [...list, entry];
  });
  client.setQueryData<SessionView>(sessionKeys.session(entry.id), (held) =>
    held === undefined ? undefined : entry,
  );
  for (const [key, tree] of client.getQueriesData<Array<SessionTreeEntry>>({
    queryKey: sessionKeys.trees,
  })) {
    if (tree === undefined) {
      continue;
    }
    if (tree.some((row) => row.id === entry.id)) {
      client.setQueryData(
        key,
        tree.map((row) => (row.id === entry.id ? entry : row)),
      );
    } else if (tree.some((row) => row.id === entry.parentSessionId)) {
      client.setQueryData(key, [...tree, entry]);
    }
  }
};

/**
 * Puts the row a write answered with (a hand-over or a take-back answer the session's view, which
 * carries no costs) into every cache, as `swapSession` does for a pushed row. The costs come from
 * the tree entry already held. A session no tree holds has none to keep, so its caches are read
 * again instead.
 */
export const swapSessionView = (client: QueryClient, view: SessionView): void => {
  const held = client
    .getQueriesData<Array<SessionTreeEntry>>({ queryKey: sessionKeys.trees })
    .flatMap(([, tree]) => tree ?? [])
    .find((row) => row.id === view.id);
  if (held === undefined) {
    inBackground(client.invalidateQueries({ queryKey: sessionKeys.all }));
    return;
  }
  swapSession(client, { ...held, ...view });
};
