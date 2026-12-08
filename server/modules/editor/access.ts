import type { EditorAccess, EditorRoot } from '../../../shared/validation/Editor';

/*
 * Who may write to which root of a project's editor (docs/editor.md, "## Access to the roots"). The
 * one decision that makes an agent's worktree safe from the owner's editor and its terminal: it is
 * the kernel's, a read-only bind (sandbox/bwrap.ts), never VS Code's readonly settings, which the
 * integrated terminal ignores.
 *
 *  - the owner's own worktree is always read-write;
 *  - an agent's worktree is read-only until the owner has unlocked it (editors.ts holds the
 *    unlocked ids for the running editor, in memory, so a stop or a hub restart locks every one
 *    again).
 */

export interface RootIdentity {
  worktreeId: number;
  ownerWorktree: boolean;
}

// A worktree of the project as a root, before its access is decided.
export interface PlaceRoot extends RootIdentity {
  path: string;
  branch: string;
}

// Owner's own first, then by id (creation order): the order of the workspace file and the view.
export const byOwnerThenId = (a: PlaceRoot, b: PlaceRoot): number =>
  Number(b.ownerWorktree) - Number(a.ownerWorktree) || a.worktreeId - b.worktreeId;

export interface BoundRoot extends RootIdentity {
  path: string;
  branch: string;
  access: EditorAccess;
}

export const accessOf = (root: RootIdentity, unlocked: ReadonlySet<number>): EditorAccess =>
  root.ownerWorktree || unlocked.has(root.worktreeId) ? 'rw' : 'ro';

/*
 * The binds a sandbox gets for the roots: each root's folder at its own path, read-only exactly
 * when its access is 'ro'. The sandbox's working directory is the first read-write root, else the
 * first root (sandboxArgs binds it last, with `cwd.readOnly`); every other root goes in `binds`.
 * Throws for no roots: an editor has nothing to open then.
 * O(n) time and memory in the roots.
 */
export const rootBinds = (
  roots: ReadonlyArray<BoundRoot>,
): {
  cwd: { path: string; readOnly: boolean };
  binds: Array<{ path: string; readOnly: boolean }>;
} => {
  const first = roots.find((root) => root.access === 'rw') ?? roots[0];
  if (first === undefined) throw new Error('An editor needs at least one root');
  return {
    cwd: { path: first.path, readOnly: first.access === 'ro' },
    binds: roots
      .filter((root) => root !== first)
      .map((root) => ({ path: root.path, readOnly: root.access === 'ro' })),
  };
};

/*
 * What the owner is told of the roots: every live worktree the editor knows, the owner's own first,
 * each with the access its launch bound it with (what it will get once attached, for one not bound
 * yet) and whether it is attached. O(w log w) time, O(w) memory.
 */
export const rootsView = (
  known: Iterable<PlaceRoot>,
  bound: ReadonlyMap<number, BoundRoot>,
  unlocked: ReadonlySet<number>,
): Array<EditorRoot> =>
  [...known].sort(byOwnerThenId).map((root) => {
    const attached = bound.get(root.worktreeId);
    return {
      worktreeId: root.worktreeId,
      branch: root.branch,
      ownerWorktree: root.ownerWorktree,
      access: attached?.access ?? accessOf(root, unlocked),
      attached: attached !== undefined,
    };
  });
