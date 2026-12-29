import { resultKit } from '../validation';
import type { KitResult } from '../validation';

/*
 * How the backup module reports a refusal: as a value, never thrown across the module's boundary
 * (every exported function answers a BackupResult). `kind` is what the transport maps to a status
 * (transport/errors.ts): 'forbidden' (403) a caller who is not the hub admin, always the same
 * 'Not allowed' whatever the configuration, so the answer says nothing about it; 'invalid' (400) a
 * body that does not pass the schema, with an issue naming each field; 'failed' (500) a database
 * or other error the caller cannot act on, with the original in `cause` for the transport to log,
 * never to show.
 */
export type BackupErrorKind = 'forbidden' | 'invalid' | 'failed';

export interface BackupIssue {
  path: string;
  message: string;
}

export class BackupError extends Error {
  readonly kind: BackupErrorKind;

  readonly issues: ReadonlyArray<BackupIssue>;

  constructor(
    message: string,
    kind: BackupErrorKind,
    extra: { issues?: ReadonlyArray<BackupIssue>; cause?: unknown } = {},
  ) {
    super(message, extra.cause === undefined ? {} : { cause: extra.cause });
    this.kind = kind;
    this.issues = extra.issues ?? [];
  }
}

export type BackupResult<T> = KitResult<BackupError, T>;

const kit = resultKit(BackupError, 'The backup settings could not be read or written');

export const { succeed, fail, invalidInput } = kit;

export const notAllowed = (): BackupError => new BackupError('Not allowed', 'forbidden');

export const attempt = async <T>(
  work: () => Promise<BackupResult<T>>,
): Promise<BackupResult<T>> => {
  try {
    return await work();
  } catch (error) {
    return fail(kit.failed(error));
  }
};

export const unwrapBackup = kit.unwrap;
