import type { QueryClient } from '@tanstack/react-query';

import type { EditorView } from '@shared/validation/Editor';
import type { WorktreeChangesView, WorktreePublishView } from '@shared/validation/Worktree';

/**
 * Every key the Editor section caches under; one place, so a swap and a fetch never disagree. All
 * but `frameUrl` sit under the library's prefix because the library socket carries the editor's
 * pushes (library/api/cache.ts applyRowUpdated), so its re-read after a gap re-reads these too.
 */
export const editorKeys = {
  all: ['library', 'editor'] as const,
  /** One worktree's editor as the hub last said it is (POST /projects/:id/editor, then pushes). */
  view: (projectId: number, worktreeId: number) =>
    ['library', 'editor', 'view', projectId, worktreeId] as const,
  /** One worktree's uncommitted files (GET /worktrees/:id/changes). */
  changes: (worktreeId: number) => ['library', 'editor', 'changes', worktreeId] as const,
  /** One owner worktree's standing against GitHub (GET /worktrees/:id/publish, then a push or an Open PR's answer). */
  publish: (worktreeId: number) => ['library', 'editor', 'publish', worktreeId] as const,
  /**
   * The ticketed url one launch's frame loads (POST .../ticket). Outside the library's prefix on
   * purpose: a ticket is good once, and a re-read would reload the frame.
   */
  frameUrl: (launchUrl: string) => ['editorFrame', launchUrl] as const,
};

/** When the last push for each editor landed, to judge an open's answer that crossed it. */
const pushedAt = new Map<string, number>();

const keyText = (projectId: number, worktreeId: number): string => `${projectId}:${worktreeId}`;

/**
 * An editor's row the hub pushed (ready, failed, stopped): swapped in as it is. A push is always
 * newer than the open whose answer may still be on its way (`openAnswer`).
 */
export const swapEditor = (client: QueryClient, row: EditorView): void => {
  pushedAt.set(keyText(row.projectId, row.worktreeId), Date.now());
  client.setQueryData<EditorView>(editorKeys.view(row.projectId, row.worktreeId), row);
};

/**
 * What an open's answer leaves in the cache. The open answers `starting` at once and the launch's
 * ready or failed push follows; when that push overtook the answer (sent at `sentAt`), the push
 * stands and the older `starting` is dropped. EditorView carries no time of its own to compare.
 */
export const openAnswer = (client: QueryClient, row: EditorView, sentAt: number): EditorView => {
  const pushed = pushedAt.get(keyText(row.projectId, row.worktreeId)) ?? 0;
  const held = client.getQueryData<EditorView>(editorKeys.view(row.projectId, row.worktreeId));
  return row.state === 'starting' && pushed >= sentAt && held !== undefined ? held : row;
};

/** A worktree's changes as a commit or a discard answered them, swapped in with no refetch. */
export const swapChanges = (client: QueryClient, view: WorktreeChangesView): void => {
  client.setQueryData<WorktreeChangesView>(editorKeys.changes(view.worktreeId), view);
};

/** A worktree's standing against GitHub as a push or an Open PR answered it, swapped in with no refetch. */
export const swapPublish = (client: QueryClient, view: WorktreePublishView): void => {
  client.setQueryData<WorktreePublishView>(editorKeys.publish(view.worktreeId), view);
};
