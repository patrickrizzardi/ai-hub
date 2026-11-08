import * as v from 'valibot';

/*
 * The Editor (docs/editor.md): VS Code in the browser (openvscode-server) on one of a project's
 * worktrees, started inside that project's sandbox and reached through the hub's editor proxy, on
 * an origin of its own. One editor per worktree; the server stops it when no window has had it open
 * for the idle timeout.
 *
 * state:
 *   starting  the sandbox and the VS Code server are coming up; `url` already says where it will be
 *   ready     the server answers; load `url` in the frame
 *   failed    it did not start, or stopped on its own after it was ready; `reason` says why in plain
 *             words. The next open starts a fresh one
 *   stopped   stopped by the owner, by the idle timeout, because its worktree was removed, or
 *             because the hub is shutting down; `reason` says which. Final: a later open starts a
 *             fresh editor at a new url
 *
 * Routes, each the signed-in user's own projects and worktrees only (another user's answers 404 like
 * one that does not exist):
 * POST   /api/v1/projects/:id/editor              { worktreeId }  opens the worktree's editor,
 *   answering its EditorView at once: 202 while it is starting, 200 when it was already ready. An
 *   open of a worktree whose editor is starting or ready answers that one; one that failed or
 *   stopped starts again. 404 for a project or worktree that is not the user's, 409 for a
 *   worktree that is removed, being removed, or whose folder is gone, and when the hub has no
 *   editor origin configured.
 * GET    /api/v1/projects/:id/editor/:worktreeId  the worktree's EditorView, 404 when it has none
 *   (never opened, or stopped).
 * POST   /api/v1/projects/:id/editor/:worktreeId/ticket  201 EditorTicketView: the url to load the
 *   ready editor's frame with, carrying a one-time sign-in ticket. The ticket is good once, for 30
 *   seconds, for that editor only, and only while the sign-in session that asked for it lasts; the
 *   editor's host trades it for a cookie of its own and redirects to `url` without it, so a reload
 *   of the frame needs no new ticket. 404 when the worktree has no editor of the user's, 409 while
 *   it is not ready.
 * DELETE /api/v1/projects/:id/editor/:worktreeId  stops it, answering its EditorView as stopped;
 *   404 when it has none.
 * Every change after the response that caused it (starting to ready or failed, an idle stop, a stop
 * because the worktree went) reaches the owner's clients as a rowUpdated message of kind editor
 * carrying the EditorView (RowUpdated.ts). A stopped editor is pushed once and then has no row: a
 * GET answers 404 from then on.
 */

export const editorStates = ['starting', 'ready', 'failed', 'stopped'] as const;

export type EditorState = (typeof editorStates)[number];

export const EditorViewSchema = v.object({
  projectId: v.number(),
  // the worktree's id, as GET /api/v1/worktrees lists it (Worktree.ts WorktreeView id)
  worktreeId: v.number(),
  state: v.picklist(editorStates),
  // why it failed or stopped, in plain words for the owner; null while starting or ready
  reason: v.nullable(v.string()),
  // the editor's page on the editor origin (its own, never the hub's), to load in a frame; null once
  // failed or stopped, since that address answers 404 from then on
  url: v.nullable(v.string()),
});

export type EditorView = v.InferOutput<typeof EditorViewSchema>;

// POST /api/v1/projects/:id/editor/:worktreeId/ticket
export const EditorTicketViewSchema = v.object({
  // the editor's url with `?ticket=<one-time ticket>`; load it once, in the frame
  url: v.string(),
});

export type EditorTicketView = v.InferOutput<typeof EditorTicketViewSchema>;

// POST /api/v1/projects/:id/editor
export const EditorOpenSchema = v.object({
  worktreeId: v.pipe(
    v.number('worktreeId must be a worktree id'),
    v.safeInteger('worktreeId must be a worktree id'),
    v.minValue(1, 'worktreeId must be a worktree id'),
  ),
});
