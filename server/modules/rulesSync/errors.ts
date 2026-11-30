import type { RuleSyncErrorCode } from '../../../shared/validation/RuleSync';

/*
 * A refusal of the rules sync's card routes whose message is safe to show the owner. `kind` maps to
 * an HTTP status (transport/errors.ts): 'notFound' is a task that is not one of the owner's
 * unimportable-file cards, 'invalid' is a field the library refuses or a body with nothing in it,
 * 'conflict' is a state that refuses it (the name is taken, the card is closed, the file is gone).
 * `code` is the stable name a caller keys on, each with its status and meaning in
 * shared/validation/RuleSync.ts. `issues` names the field a refusal is about.
 */
export type RuleSyncErrorKind = 'notFound' | 'invalid' | 'conflict';

export type { RuleSyncErrorCode };

export class RuleSyncError extends Error {
  readonly kind: RuleSyncErrorKind;

  readonly code: RuleSyncErrorCode;

  readonly issues: ReadonlyArray<{ path: string; message: string }>;

  constructor(
    message: string,
    kind: RuleSyncErrorKind,
    code: RuleSyncErrorCode,
    issues: ReadonlyArray<{ path: string; message: string }> = [],
  ) {
    super(message);
    this.kind = kind;
    this.code = code;
    this.issues = issues;
  }
}
