/*
 * A refusal in the library module whose message is safe to show a user. `kind` is what a caller
 * maps to its own vocabulary (an HTTP status, a socket error code): 'notFound' covers a row that
 * does not exist and one that belongs to someone else, which are indistinguishable on purpose;
 * 'conflict' is a name the user already uses.
 */
export class LibraryError extends Error {
  readonly kind: 'notFound' | 'conflict';

  constructor(message: string, kind: 'notFound' | 'conflict') {
    super(message);
    this.kind = kind;
  }
}
