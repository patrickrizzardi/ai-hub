import type { EditorState } from '../../../shared/validation/Editor';
import type { BoundRoot, PlaceRoot } from './access';
import type { RunningEditor } from './launch';

/*
 * One editor of the registry (editors.ts) as the registry and its root events (rootEvents.ts) both
 * see it. Plain data: every change of it is made under its project's lock.
 */

export interface Editor {
  serial: number;
  launchId: string;
  userId: number;
  projectId: number;
  gitDir: string;
  state: EditorState;
  reason: string | null;
  origin: string;
  url: string;
  // every live worktree of the project as far as the editor knows, and the ones its launch bound
  known: Map<number, PlaceRoot>;
  bound: Map<number, BoundRoot>;
  // the agent worktrees the owner unlocked
  unlocked: Set<number>;
  abort: AbortController;
  // the background start, settled once its launch has given everything back or is running
  starting: Promise<void>;
  running: RunningEditor | null;
  windows: Set<() => void>;
}

export const isRunning = (editor: Editor): boolean =>
  editor.state === 'starting' || editor.state === 'ready';
