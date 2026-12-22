import type { ReactionErrorCode } from '../../../../shared/validation/Reaction';

export type ReactionErrorKind = 'invalid' | 'notFound' | 'conflict';

export class ReactionError extends Error {
  readonly kind: ReactionErrorKind;
  readonly code: ReactionErrorCode | undefined;

  constructor(message: string, kind: ReactionErrorKind, code?: ReactionErrorCode) {
    super(message);
    this.kind = kind;
    this.code = code;
  }
}
