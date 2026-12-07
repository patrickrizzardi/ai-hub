import { useMemo } from 'react';

import { useAllSessions } from '@/features/sessions/api/queries';
import { inBackground } from '@/lib/background';

import { useAgents } from '../library/api/queries';
import type { LiveWorkFeed } from './api/liveWork';
import { useLiveWork } from './api/liveWork';
import { useLiveWorktrees, useWorktreeChanges } from './api/queries';
import type { WorktreeRow } from './logic/worktrees';
import { pickedRow, worktreeRows } from './logic/worktrees';

export interface EditorWorktrees {
  /** Null while the worktrees load, or when they could not be. */
  readonly rows: ReadonlyArray<WorktreeRow> | null;
  /** Why the worktrees could not be loaded, with its retry; null when they were. */
  readonly failure: { readonly message: string; readonly retry: () => void } | null;
  /** The worktree the section shows: the one picked on this visit, else the first row (the owner's own when there is one). */
  readonly open: WorktreeRow | null;
  /** How many files the open worktree holds uncommitted; null until read. */
  readonly uncommitted: number | null;
  /** The project's live work: changed files, meters, collisions and presence. */
  readonly feed: LiveWorkFeed;
}

/**
 * The project's worktrees as the Editor section and its tab read them: the picker's rows, the one
 * open, and its uncommitted count, which the tab shows in amber whatever section is showing (kept
 * changes stay flagged until they are committed or discarded). With no pick on this visit the open
 * one is the owner's own when there is one, so after a reload the tab counts that worktree's.
 * While the section shows (`live`) the project's live work feed is followed, and the count is read
 * again when the feed says the open worktree's files changed.
 */
export const useEditorWorktrees = (
  projectId: number,
  pickedId: number | undefined,
  live: boolean,
): EditorWorktrees => {
  const worktrees = useLiveWorktrees();
  const sessions = useAllSessions();
  const agents = useAgents();
  // the rows wait for the sessions and the agents too: which worktree opens first depends on what
  // its agent is doing, and a pick made before that is known would open one and then another
  const waiting = (query: { data: unknown; isError: boolean }): boolean =>
    query.data === undefined && !query.isError;
  const rows = useMemo(() => {
    if (worktrees.data === undefined || waiting(sessions) || waiting(agents)) {
      return null;
    }
    const names = new Map((agents.data ?? []).map((agent) => [agent.id, agent.name]));
    return worktreeRows(projectId, worktrees.data, {
      sessions: sessions.data ?? [],
      agentName: (id) => names.get(id) ?? null,
      now: Date.now(),
    });
  }, [projectId, worktrees.data, sessions, agents]);
  const open = rows === null ? null : pickedRow(rows, pickedId);
  const feed = useLiveWork(projectId, live);
  const openLive = feed.data?.worktrees.find((row) => row.worktreeId === open?.worktree.id);
  const changes = useWorktreeChanges(open?.worktree.id ?? null, openLive?.updatedAt);
  return {
    feed,
    rows,
    failure:
      worktrees.isError && worktrees.data === undefined
        ? {
            message: worktrees.error.message,
            retry: () => {
              inBackground(worktrees.refetch());
            },
          }
        : null,
    open,
    uncommitted: changes.data?.files.length ?? null,
  };
};
