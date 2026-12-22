/*
 * A refusal of the services module whose message is safe to show a user. `kind` maps to an HTTP
 * status (transport/errors.ts): 'notFound' is a service or instance that does not exist; 'invalid'
 * is input no service could take; 'conflict' is a request the current state refuses (a disabled
 * service, a version not allowed, a wipe under a lease, the daemon not answering).
 * A start that failed is the subclass in startError.ts.
 */
import type { ServicesErrorCode } from '../../../shared/validation/ServiceAttachment';
import { ADMIN_LOCK_WAIT_SECONDS, ADMIN_WORK_MS } from './definition';
import type { ServiceDefinition } from './definition';

export type ServicesErrorKind = 'notFound' | 'invalid' | 'conflict';

// A refused field: the dotted path of the input it is in (`databases.1`, `env.password`) and why.
export interface ServicesIssue {
  path: string;
  message: string;
}

/*
 * `code`, when set, is the stable name a client keys its message on (ServiceAttachment.ts
 * ServicesErrorCode), `issues` the fields a refused name is in, and `detail` what a database server
 * said, scrubbed of every password: the message says the cause in plain words, and the server's own
 * line stays beside it for whoever needs it.
 */
export class ServicesError extends Error {
  readonly kind: ServicesErrorKind;

  readonly code: ServicesErrorCode | undefined;

  readonly issues: ReadonlyArray<ServicesIssue>;

  readonly detail: string | null;

  constructor(
    message: string,
    kind: ServicesErrorKind,
    code?: ServicesErrorCode,
    {
      issues = [],
      detail = null,
    }: { issues?: ReadonlyArray<ServicesIssue>; detail?: string | null } = {},
  ) {
    super(message);
    this.kind = kind;
    this.code = code;
    this.issues = issues;
    this.detail = detail;
  }
}

/*
 * What went wrong with an admin statement, in plain words, from the error a definition threw: a
 * lock another connection held past the wait (MySQL's lock_wait_timeout, Postgres's lock_timeout),
 * a connection's work past its deadline (definition.ts adminDeadline), a server that could not be
 * reached, or else a refusal. The server's own text is the caller's `detail`.
 */
export const ADMIN_REFUSED_CAUSE =
  "the instance refused the hub's admin sign-in, so its admin password no longer matches the one the hub holds";

export const isAdminRefusedCause = (cause: string): boolean =>
  cause.startsWith(ADMIN_REFUSED_CAUSE);

export const plainCause = (error: unknown): string => {
  const text = error instanceof Error ? error.message : String(error);
  if (
    /access denied|WRONGPASS|invalid username-password|password authentication failed/i.test(text)
  ) {
    return ADMIN_REFUSED_CAUSE;
  }
  if (/lock wait timeout|lock timeout|canceling statement due to lock/i.test(text)) {
    return `another connection to it (a dev server, a test run, an open client) held a lock for more than ${ADMIN_LOCK_WAIT_SECONDS} seconds; close it and try again`;
  }
  if (
    /did not finish within|statement timeout|canceling statement due to statement timeout/i.test(
      text,
    )
  ) {
    return `the server did not finish within ${ADMIN_WORK_MS / 1000} seconds`;
  }
  // Bun's Postgres client words a refused connection "Failed to connect" and puts the cause in its code
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : '';
  if (
    /ECONNREFUSED|ECONNRESET|connection (?:refused|closed|terminated)|ETIMEDOUT|Failed to connect|did not accept connections/i.test(
      text,
    ) ||
    /^ERR_(?:POSTGRES|MYSQL)_CONNECTION/.test(String(code))
  ) {
    return 'the hub lost its connection to the server';
  }
  return 'the server refused the statement';
};

// An error's text for a message or a log line, never empty: `empty` when it gave none.
export const reasonOf = (error: unknown, empty = 'it gave no reason'): string => {
  const text = error instanceof Error ? error.message : String(error);
  return text.trim() === '' ? empty : text;
};

// Text as a sentence: a full stop added when it ends with none.
export const sentenceOf = (text: string): string =>
  /[.!?…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`;

// Names as a sentence lists them: `a`, `a and b`, `a, b and c`.
export const namesOf = (names: ReadonlyArray<string>): string =>
  names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;

/*
 * What removing an attachment deletes, as a clause that follows a colon or a semicolon in a message
 * written for one attachment of a service: the one place the wording lives, so a refusal, a launch
 * error and a tool never say less than what the removal does (attachments.ts detachLocked): the
 * project's whole instance, container and data volume, including any database (or, with no
 * databases, any key) the attachment does not list.
 */
export const removalEffect = (
  definition: Pick<ServiceDefinition, 'label' | 'hasDatabases'>,
): string =>
  `removing an attachment removes the project's whole ${definition.label} instance, its container and data volume, including ${definition.hasDatabases ? 'any database the attachment does not list' : 'every key'}`;

// removalEffect for a message that is not about one service.
export const REMOVAL_EFFECT_OF_ANY =
  "removing an attachment removes the project's whole instance of that service, its container and data volume, including any database or key the attachment does not list";
