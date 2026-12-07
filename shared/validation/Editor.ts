import * as v from 'valibot';

/*
 * The Editor (docs/editor.md): one VS Code in the browser (openvscode-server) per project, with
 * every live worktree of the project as a root of its workspace, started inside the project's
 * sandbox and reached through the hub's editor proxy, on an origin of the project's own. The server
 * stops it when no window has had it open for the idle timeout.
 *
 * Access to a root is decided by the kernel, not by VS Code: the owner's own worktrees are bound
 * read-write; an agent's worktree is bound read-only (`ro`) until the owner unlocks it, and a write
 * to it, from the editor or its terminal, fails with EROFS. Unlocking or locking one restarts the
 * editor with the changed bind. The unlocked set lives in the hub's memory, with the running
 * editor: a stop, a failed editor opened again, and a hub restart all leave every agent worktree
 * locked.
 *
 * state:
 *   starting  the sandbox and the VS Code server are coming up; `url` already says where it will be
 *   ready     the server answers; load `url` in the frame
 *   failed    it did not start, or stopped on its own after it was ready; `reason` says why in plain
 *             words. The next open starts a fresh one
 *   stopped   stopped by the owner, by the idle timeout, or because the hub is shutting down;
 *             `reason` says which. Final: a later open starts a fresh editor at a new url
 *
 * roots: every live worktree of the project, the owner's own first then the agents', each by the
 * worktree's id as GET /api/v1/worktrees lists it.
 *   ownerWorktree  the owner's own worktree (always writable), not an agent's
 *   access         what the kernel gives the editor: 'rw', or 'ro' for an agent's worktree that is
 *                  locked. For a worktree that is not attached, what it will get once it is
 *   attached       the editor's workspace holds it. A worktree made after the editor started is
 *                  listed with attached false until an attach restarts the editor with it; a worktree
 *                  removed leaves the list, and the workspace, live, with no restart
 *
 * Routes, each the signed-in user's own projects only (another user's answers 404 like one that
 * does not exist). Every route but the ticket answers the project's EditorView; a restart answers
 * 202 with state starting and a new url, since the editor comes back under a new launch id on the
 * same origin:
 * POST   /api/v1/projects/:id/editor  opens the project's editor: 202 while it is starting, 200
 *   when it was already starting or ready (idempotent); one that failed or stopped starts again.
 *   409 for a project with no live worktree whose folder is there, and when the hub has no editor
 *   origin configured.
 * GET    /api/v1/projects/:id/editor  the project's EditorView, 404 when it has none (never opened,
 *   or stopped).
 * DELETE /api/v1/projects/:id/editor  stops it, answering its EditorView as stopped; 404 when it
 *   has none.
 * POST   /api/v1/projects/:id/editor/ticket  201 EditorTicketView: the url to load the ready
 *   editor's frame with, carrying a one-time sign-in ticket. The ticket is good once, for 30
 *   seconds, for that editor only, and only while the sign-in session that asked for it lasts; the
 *   editor's host trades it for a cookie of its own and redirects to `url` without it, so a reload
 *   of the frame needs no new ticket. 404 when the project has no editor, 409 while it is not ready.
 * POST   /api/v1/projects/:id/editor/attach  restarts a starting or ready editor with every live
 *   worktree attached, as the lock state stands; 200 and no restart when all are attached already.
 *   404 when the project has no editor, 409 when it is not starting or ready.
 * POST   /api/v1/projects/:id/editor/worktrees/:worktreeId/unlock  restarts a starting or ready
 *   editor with that agent worktree bound read-write (and every live worktree attached); 200 and no
 *   restart when it is unlocked already. 404 for a worktree that is not a root of this editor, 409
 *   for an owner's worktree (never locked) or an editor that is not starting or ready.
 * POST   /api/v1/projects/:id/editor/worktrees/:worktreeId/lock  the same, read-only again.
 * Every change after the response that caused it (starting to ready or failed, an idle stop, a
 * worktree made or removed) reaches the owner's clients as a rowUpdated message of kind editor
 * carrying the EditorView (RowUpdated.ts), keyed by projectId. A stopped editor is pushed once and
 * then has no row: a GET answers 404 from then on.
 */

export const editorStates = ['starting', 'ready', 'failed', 'stopped'] as const;

export type EditorState = (typeof editorStates)[number];

export const editorAccesses = ['rw', 'ro'] as const;

export type EditorAccess = (typeof editorAccesses)[number];

export const EditorRootSchema = v.object({
  // the worktree's id, as GET /api/v1/worktrees lists it (Worktree.ts WorktreeView id)
  worktreeId: v.number(),
  branch: v.string(),
  ownerWorktree: v.boolean(),
  access: v.picklist(editorAccesses),
  attached: v.boolean(),
});

export type EditorRoot = v.InferOutput<typeof EditorRootSchema>;

export const EditorViewSchema = v.object({
  projectId: v.number(),
  state: v.picklist(editorStates),
  // why it failed or stopped, in plain words for the owner; null while starting or ready
  reason: v.nullable(v.string()),
  // the editor's page on the editor origin (its own, never the hub's), to load in a frame; null once
  // failed or stopped, since that address answers 404 from then on
  url: v.nullable(v.string()),
  roots: v.array(EditorRootSchema),
});

export type EditorView = v.InferOutput<typeof EditorViewSchema>;

// POST /api/v1/projects/:id/editor/ticket
export const EditorTicketViewSchema = v.object({
  // the editor's url with `?ticket=<one-time ticket>`; load it once, in the frame
  url: v.string(),
});

export type EditorTicketView = v.InferOutput<typeof EditorTicketViewSchema>;
