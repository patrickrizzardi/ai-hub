/*
 * A refusal of the editor module whose message is safe to show the owner. `kind` maps to an HTTP
 * status (transport/errors.ts): 'notFound' is a project, worktree or editor that is not the
 * caller's or does not exist; 'conflict' is a worktree the editor cannot open now (removed, being
 * removed, its folder gone) or a hub with no editor origin configured.
 */

export type EditorErrorKind = 'notFound' | 'conflict';

export class EditorError extends Error {
  readonly kind: EditorErrorKind;

  constructor(message: string, kind: EditorErrorKind) {
    super(message);
    this.kind = kind;
  }
}
