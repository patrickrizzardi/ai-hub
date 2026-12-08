import type { EditorState } from '@shared/validation/Editor';

/*
 * A restart of the project's one VS Code that the owner asked for (docs/editor.md, "Unlocking and
 * locking"): Unlock and Lock change a root's bind, Attach adds the worktrees made since it started.
 * The hub answers 202 at once and the editor comes back under a new url; until it does, the Editor
 * shows the restarting note, and after RESTART_GIVE_UP_MS with no answer it says VS Code did not
 * come back. Pure, so the rules that decide which note shows are tested without a socket.
 */

export type RestartKind = 'unlock' | 'lock' | 'attach';

/** How long VS Code may take to come back before the Editor says it did not (ui-standards "Editor"). */
export const RESTART_GIVE_UP_MS = 30_000;

export interface Restart {
  /** Told apart from the others the owner has queued behind it. */
  readonly id: number;
  readonly kind: RestartKind;
  /** The worktree it unlocks, locks or adds; null for an attach of every worktree. */
  readonly worktreeId: number | null;
  /** Epoch ms of the press, or of the last "Start VS Code again". */
  readonly startedAt: number;
  /** The hub has answered the request: from here the editor's own state says whether it is back. */
  readonly answered: boolean;
}

/**
 * The restarts still waiting for VS Code: one the hub has answered ends once the editor is not
 * starting any more (ready, or failed or stopped, which have notes of their own); one it has not
 * answered yet waits for the answer. The editor may be `ready` before the answer (the old launch),
 * so an unanswered restart never ends on the editor's state.
 */
export const stillRestarting = (
  restarts: ReadonlyArray<Restart>,
  state: EditorState | undefined,
): Array<Restart> => restarts.filter((restart) => !restart.answered || state === 'starting');

/** Whether the oldest waiting restart has had no answer for longer than the give-up time. */
export const gaveUp = (restarts: ReadonlyArray<Restart>, now: number): boolean =>
  restarts.some((restart) => now - restart.startedAt >= RESTART_GIVE_UP_MS);

/** What a strip says while its worktree is being unlocked, locked or added. */
export const busyWords: Record<RestartKind, string> = {
  unlock: 'Unlocking…',
  lock: 'Locking…',
  attach: 'Attaching…',
};

/** The restarting note's title: what VS Code is restarting for, naming the worktree by its monogram or owner. */
export const restartTitle = (kind: RestartKind, subject: string): string => {
  if (kind === 'unlock') {
    return `Restarting VS Code to unlock ${subject}`;
  }
  return kind === 'lock'
    ? `Restarting VS Code to lock ${subject}`
    : `Restarting VS Code to add ${subject}`;
};

/** What the give-up note says the worktree is: unlocked, locked again, or (an attach) not in VS Code yet. */
export const gaveUpState = (kind: RestartKind, subject: string): string => {
  if (kind === 'unlock') {
    return `${subject} is unlocked and your files are safe on disk: everything was autosaved before the restart.`;
  }
  return kind === 'lock'
    ? `${subject} is locked again and your files are safe on disk: everything was autosaved before the restart.`
    : `Your files are safe on disk: everything was autosaved before the restart.`;
};

/**
 * What a worktree's strip shows busy, or null: its own unlock or lock still waiting, or an attach
 * (which adds every worktree not in VS Code yet, so each of those strips is busy with it).
 */
export const busyKind = (
  restarts: ReadonlyArray<Restart>,
  worktreeId: number,
  attached: boolean,
): RestartKind | null => {
  const own = restarts.find((restart) => restart.worktreeId === worktreeId);
  if (own !== undefined) {
    return own.kind;
  }
  return !attached && restarts.some((restart) => restart.kind === 'attach') ? 'attach' : null;
};
