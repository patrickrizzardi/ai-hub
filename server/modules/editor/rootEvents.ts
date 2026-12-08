import type { EditorView } from '../../../shared/validation/Editor';
import type { PlaceRoot, BoundRoot } from './access';
import { isRunning } from './editorState';
import type { Editor } from './editorState';
import type { Place } from './place';

/*
 * What the registry does when the hub's worktrees change under a running editor (editors.ts,
 * worktrees/lifecycle.ts): one made (listed, not attached), one removed (dropped, from the
 * workspace file live when it was bound), and one about to be removed (detachRoot: a read-write
 * root is taken out of the editor by a restart first, so no save can land late). Each runs under its
 * project's lock and never throws; a failure is logged.
 */

export interface RootEventsDeps {
  withLock: <Result>(projectId: number, work: () => Promise<Result>) => Promise<Result>;
  editorOf: (projectId: number) => Editor | undefined;
  halt: (editor: Editor, reason: string, announce?: boolean) => Promise<void>;
  relaunch: (editor: Editor, place: Place, unlocked: ReadonlySet<number>) => Promise<EditorView>;
  push: (editor: Editor) => void;
  placeOf: (userId: number, projectId: number) => Promise<Place>;
  writeWorkspace: (projectId: number, roots: ReadonlyArray<BoundRoot>) => Promise<void>;
}

export interface RootEvents {
  worktreeAdded: (projectId: number, root: PlaceRoot) => Promise<void>;
  worktreeRemoved: (projectId: number, worktreeId: number) => Promise<void>;
  detachRoot: (projectId: number, worktreeId: number) => Promise<boolean>;
}

export const createRootEvents = ({
  withLock,
  editorOf,
  halt,
  relaunch,
  push,
  placeOf,
  writeWorkspace,
}: RootEventsDeps): RootEvents => {
  const worktreeAdded: RootEvents['worktreeAdded'] = async (projectId, root) =>
    withLock(projectId, async () => {
      const editor = editorOf(projectId);
      if (editor === undefined || editor.known.has(root.worktreeId)) return Promise.resolve();
      editor.known.set(root.worktreeId, root);
      push(editor);
      return Promise.resolve();
    });

  const worktreeRemoved: RootEvents['worktreeRemoved'] = async (projectId, worktreeId) =>
    withLock(projectId, async () => {
      const editor = editorOf(projectId);
      if (editor === undefined || !editor.known.delete(worktreeId)) return;
      editor.unlocked.delete(worktreeId);
      const wasBound = editor.bound.delete(worktreeId);
      // the editor follows its workspace file live: no restart, the root just leaves
      if (wasBound && isRunning(editor)) {
        await writeWorkspace(projectId, [...editor.bound.values()]).catch((error: unknown) => {
          console.error(`Rewriting the workspace file of project ${projectId} failed`, error);
        });
      }
      push(editor);
    }).catch((error: unknown) => {
      console.error(
        `Dropping worktree ${worktreeId} from the editor of project ${projectId} failed`,
        error,
      );
    });

  const detachRoot: RootEvents['detachRoot'] = async (projectId, worktreeId) =>
    withLock(projectId, async () => {
      const editor = editorOf(projectId);
      if (editor === undefined || !isRunning(editor)) return false;
      const leaving = editor.known.get(worktreeId);
      if (editor.bound.get(worktreeId)?.access !== 'rw' || leaving === undefined) return false;
      const place = await placeOf(editor.userId, projectId).catch((error: unknown) => {
        console.error(`Reading the roots of project ${projectId} to detach one failed`, error);
        return null;
      });
      const roots = place?.roots.filter((root) => root.worktreeId !== worktreeId) ?? [];
      if (place === null || roots.length === 0) {
        await halt(editor, 'Its last worktree is being removed');
        return true;
      }
      const unlocked = new Set(editor.unlocked);
      unlocked.delete(worktreeId);
      await relaunch(editor, { ...place, roots }, unlocked);
      // listed, not attached, until its removal ends (worktreeRemoved) or is refused (an attach)
      const next = editorOf(projectId);
      next?.known.set(worktreeId, leaving);
      if (next !== undefined) push(next);
      return true;
    }).catch((error: unknown) => {
      console.error(
        `Detaching worktree ${worktreeId} from the editor of project ${projectId} failed`,
        error,
      );
      return true;
    });

  return { worktreeAdded, worktreeRemoved, detachRoot };
};
