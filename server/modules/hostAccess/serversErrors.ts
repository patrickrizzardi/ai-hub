import type { ServersErrorCode } from '../../../shared/validation/Server';

/*
 * A refusal of the hostAccess module whose message is safe to show a user; no message ever holds a
 * key. `kind` maps to an HTTP status (transport/errors.ts): 'notFound' covers a server that does
 * not exist and one that belongs to someone else, which look the same on purpose; 'invalid' is
 * input no server could take (a key that is not a private key); 'conflict' is a state that refuses
 * it (a name taken, a server not yet usable); 'upstream' and 'timeout' are a server that could not
 * be reached or did not answer in time. `code` is the stable name a caller keys on, each
 * listed with its meaning in shared/validation/Server.ts (serversErrorCodes).
 */
export type ServersErrorKind =
  | 'notFound'
  | 'invalid'
  | 'conflict'
  // the server answered, or failed to, in a way that is not the caller's input: 502 and 504
  | 'upstream'
  | 'timeout';

export type { ServersErrorCode };

export class ServersError extends Error {
  readonly kind: ServersErrorKind;

  readonly code: ServersErrorCode;

  constructor(message: string, kind: ServersErrorKind, code: ServersErrorCode) {
    super(message);
    this.kind = kind;
    this.code = code;
  }
}

export const serverNotFound = (): ServersError =>
  new ServersError('No such server', 'notFound', 'serverNotFound');
