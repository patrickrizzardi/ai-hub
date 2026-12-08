import type { QueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import { isOwnerStarted } from '../logic/ownerStarted';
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
  /** A session's images, the gallery's source (api/images.ts). */
  images: (id: string) => ['sessions', 'images', id] as const,
  /** A session's files (PDFs, text, Office documents) its messages carried (api/files.ts). */
  files: (id: string) => ['sessions', 'files', id] as const,
  /** The questions a session's agent asked you (api/questions.ts). */
  questions: (id: string) => ['sessions', 'questions', id] as const,
  handoverReceivers: (id: string) => ['sessions', 'handover-receivers', id] as const,
};

/**
 * Puts a pushed session row (rowUpdated, kind session) into every cache that shows it, in place of
 * what is there and with no refetch: the top-level list when it is one the owner started (never a
 * verifier session, which has no parent but is the hub's), the list
 * of every session, its own entry, and each cached tree that holds it. A session new to a tree (a dispatch just made) is
 * added to the tree of the session that dispatched it, after the rows already there, which is
 * the order a dispatch creates them in (GET /sessions/:id/tree lists the rest by creation).
 */
export const swapSession = (client: QueryClient, entry: SessionTreeEntry): void => {
  // a session the owner handed over has a parent now, and stays in the owner's own list; a
  // verifier has none and is still not the owner's (topLevel leaves it out on the server)
  if (isOwnerStarted(entry)) {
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
  const own = client.getQueryData<Array<SessionTreeEntry>>(sessionKeys.tree(entry.id));
  for (const [key, tree] of client.getQueriesData<Array<SessionTreeEntry>>({
    queryKey: sessionKeys.trees,
  })) {
    const next = tree === undefined ? null : treeWith(tree, entry, own);
    if (next === 'reread') {
      inBackground(client.invalidateQueries({ queryKey: key, exact: true }));
    } else if (next !== null) {
      client.setQueryData(key, next);
    }
  }
};

/** The rows of `tree` below `id`, at any depth. */
const below = (tree: ReadonlyArray<SessionTreeEntry>, id: string): Set<string> => {
  const ids = new Set<string>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of tree) {
      const parent = row.parentSessionId;
      if (!ids.has(row.id) && parent !== null && (parent === id || ids.has(parent))) {
        ids.add(row.id);
        grew = true;
      }
    }
  }
  return ids;
};

/**
 * One cached tree's share of a swapped row. A tree rooted at the row, or one that holds it under
 * the same parent chain, takes the new row in place. One that holds it but no longer holds its
 * parent (a take-back, or a hand-over to another receiver) drops it and everything below it. One
 * that holds the new parent and not the row gets it appended: a session new to the tree (a
 * dispatch, no rows of its own yet) alone, a handed-over one with its own cached tree under it.
 * When that own tree is not held its subtree is unknown, so the tree is read again rather than
 * left holding the row without what hangs from it.
 */
const treeWith = (
  tree: ReadonlyArray<SessionTreeEntry>,
  entry: SessionTreeEntry,
  own: ReadonlyArray<SessionTreeEntry> | undefined,
): Array<SessionTreeEntry> | 'reread' | null => {
  const put = (rows: ReadonlyArray<SessionTreeEntry>): Array<SessionTreeEntry> =>
    rows.map((row) => (row.id === entry.id ? entry : row));
  if (tree[0]?.id === entry.id) {
    return put(tree);
  }
  if (tree.some((row) => row.id === entry.id)) {
    if (tree.some((row) => row.id === entry.parentSessionId)) {
      return put(tree);
    }
    const gone = new Set([entry.id, ...below(tree, entry.id)]);
    return put(tree.filter((row) => !gone.has(row.id)));
  }
  if (!tree.some((row) => row.id === entry.parentSessionId)) {
    return null;
  }
  if (entry.handedTo === null) {
    return [...tree, entry];
  }
  return own === undefined
    ? 'reread'
    : [...tree, entry, ...own.filter((row) => row.id !== entry.id)];
};

/**
 * Puts the row a write answered with (a hand-over or a take-back answer the session's view, which
 * carries no costs) into every cache, as `swapSession` does for a pushed row. The costs come from
 * the tree entry already held. A session no tree holds has none to keep, so its list, its own
 * entry and the trees it roots or hangs from are read again instead; never a transcript, which
 * re-reading would append to words the live conversation already shows.
 */
export const swapSessionView = (client: QueryClient, view: SessionView): void => {
  const held = client
    .getQueriesData<Array<SessionTreeEntry>>({ queryKey: sessionKeys.trees })
    .flatMap(([, tree]) => tree ?? [])
    .find((row) => row.id === view.id);
  if (held === undefined) {
    const keys: Array<ReadonlyArray<unknown>> = [
      sessionKeys.list,
      sessionKeys.every,
      sessionKeys.session(view.id),
      sessionKeys.tree(view.id),
    ];
    if (view.parentSessionId !== null) {
      keys.push(sessionKeys.tree(view.parentSessionId));
    }
    for (const queryKey of keys) {
      inBackground(client.invalidateQueries({ queryKey, exact: true }));
    }
    return;
  }
  swapSession(client, { ...held, ...view });
};
