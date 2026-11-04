/*
 * A refusal of the services module whose message is safe to show a user. `kind` maps to an HTTP
 * status (transport/errors.ts): 'notFound' is a service or instance that does not exist; 'invalid'
 * is input no service could take; 'conflict' is a request the current state refuses (a disabled
 * service, a version not allowed, a wipe under a lease, the daemon not answering).
 * A start that failed is the subclass in startError.ts.
 */
import type { ServicesErrorCode } from '../../../shared/validation/ServiceAttachment';

export type ServicesErrorKind = 'notFound' | 'invalid' | 'conflict';

// A refused field: the dotted path of the input it is in (`databases.1`, `env.password`) and why.
export interface ServicesIssue {
  path: string;
  message: string;
}

/*
 * `code`, when set, is the stable name a client keys its message on (ServiceAttachment.ts
 * ServicesErrorCode), and `issues` the fields a refused name is in.
 */
export class ServicesError extends Error {
  readonly kind: ServicesErrorKind;

  readonly code: ServicesErrorCode | undefined;

  readonly issues: ReadonlyArray<ServicesIssue>;

  constructor(
    message: string,
    kind: ServicesErrorKind,
    code?: ServicesErrorCode,
    issues: ReadonlyArray<ServicesIssue> = [],
  ) {
    super(message);
    this.kind = kind;
    this.code = code;
    this.issues = issues;
  }
}

// An error's text for a message or a log line, never empty: `empty` when it gave none.
export const reasonOf = (error: unknown, empty = 'it gave no reason'): string => {
  const text = error instanceof Error ? error.message : String(error);
  return text.trim() === '' ? empty : text;
};

// Names as a sentence lists them: `a`, `a and b`, `a, b and c`.
export const namesOf = (names: ReadonlyArray<string>): string =>
  names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
