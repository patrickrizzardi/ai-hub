/*
 * A refusal of the services module whose message is safe to show a user. `kind` maps to an HTTP
 * status (transport/errors.ts): 'notFound' is a service or instance that does not exist; 'invalid'
 * is input no service could take; 'conflict' is a request the current state refuses (a disabled
 * service, a version not allowed, a wipe under a lease, the daemon not answering).
 * A start that failed is the subclass in startError.ts.
 */
export type ServicesErrorKind = 'notFound' | 'invalid' | 'conflict';

export class ServicesError extends Error {
  readonly kind: ServicesErrorKind;

  constructor(message: string, kind: ServicesErrorKind) {
    super(message);
    this.kind = kind;
  }
}
