/*
 * A refusal of the secrets module whose message is safe to show a user; no message ever holds a
 * value. `kind` maps to an HTTP status (transport/errors.ts): 'notFound' covers a row that does not
 * exist and one that belongs to someone else, which look the same on purpose; 'invalid' is a
 * request that cannot apply to this row (renaming a GitHub token, testing a project secret);
 * 'conflict' is a name already taken, or a delete refused because something uses the row, with
 * each reason in `reasons` as a sentence.
 */
export type SecretsErrorKind = 'notFound' | 'invalid' | 'conflict';

export class SecretsError extends Error {
  readonly kind: SecretsErrorKind;

  readonly reasons: ReadonlyArray<string>;

  constructor(message: string, kind: SecretsErrorKind, reasons: ReadonlyArray<string> = []) {
    super(message);
    this.kind = kind;
    this.reasons = reasons;
  }
}
