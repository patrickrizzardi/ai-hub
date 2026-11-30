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

// The fields of a stored secret that name it, never its value.
export interface UnreadableSecret {
  kind: string;
  id: number;
  name: string;
  envName: string | null;
}

// What a user is told of a secret the hub's key cannot open: which one (its name, and its id for a
// kind with no variable name; never its value) and what to do. A project secret is named by its
// variable, as an agent sees it.
export const unreadableSecretMessage = (row: UnreadableSecret): string => {
  if (row.kind === 'project') {
    return `The project secret ${row.envName ?? ''} ("${row.name}") can't be read with the hub's key. Enter its value again in the project's secrets, or delete it, then send the message again.`;
  }
  return `The ${row.kind} secret "${row.name}" (id ${row.id}) can't be read with the hub's key. Enter its value again in the secrets page, or delete it, then send the message again.`;
};
