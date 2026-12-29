import { resultKit } from '../validation';
import type { KitResult } from '../validation';

/*
 * How the host access module reports a refusal: as a value, never thrown across the module's
 * boundary (every exported function answers a HostAccessResult). `kind` is what the transport maps
 * to a status (transport/errors.ts): 'notFound'
 * (404) a command that does not exist and one that belongs to someone else, which look the same on
 * purpose; 'invalid' (400) input that fails its schema; 'conflict' (409) a command that has already
 * ended, which never changes again; and 'failed' (500) a database or other error the caller cannot
 * act on, with the original in `cause` for the transport to log, never to show. No message holds a
 * command, an output or a secret value.
 */
export type HostAccessErrorKind = 'notFound' | 'invalid' | 'conflict' | 'failed';

export interface HostAccessIssue {
  path: string;
  message: string;
}

export class HostAccessError extends Error {
  readonly kind: HostAccessErrorKind;
  readonly issues: ReadonlyArray<HostAccessIssue>;

  constructor(
    message: string,
    kind: HostAccessErrorKind,
    extra: { issues?: ReadonlyArray<HostAccessIssue>; cause?: unknown } = {},
  ) {
    super(message, extra.cause === undefined ? {} : { cause: extra.cause });
    this.kind = kind;
    this.issues = extra.issues ?? [];
  }
}

export type HostAccessResult<T> = KitResult<HostAccessError, T>;

const kit = resultKit(HostAccessError, 'The host command log could not be read or written');

export const { succeed, fail, parseInput, attempt } = kit;

export const unwrapHostAccess = kit.unwrap;

export const noSuchCommand = (): HostAccessError =>
  new HostAccessError('No such host command', 'notFound');

export const alreadyEnded = (): HostAccessError =>
  new HostAccessError('This host command has already ended', 'conflict');
