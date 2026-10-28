import { UniqueConstraintError } from 'sequelize';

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

// What a failed write should throw: a unique-constraint failure (the (userId, name) index) becomes
// the 'conflict' a user can act on; anything else passes through unchanged.
export const nameTaken = (kind: string, error: unknown): unknown =>
  error instanceof UniqueConstraintError
    ? new LibraryError(`You already have a ${kind} with that name`, 'conflict')
    : error;
