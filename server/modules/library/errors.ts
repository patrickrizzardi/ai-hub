import { UniqueConstraintError } from 'sequelize';

export class LibraryError extends Error {
  readonly kind: 'notFound' | 'conflict';

  constructor(message: string, kind: 'notFound' | 'conflict') {
    super(message);
    this.kind = kind;
  }
}

export const nameTaken = (kind: string, error: unknown): unknown =>
  error instanceof UniqueConstraintError
    ? new LibraryError(`You already have a ${kind} with that name`, 'conflict')
    : error;
