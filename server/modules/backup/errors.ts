import * as v from 'valibot';
import { issueText } from '../validation/issueText';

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

export type BackupResult<T> = { ok: true; value: T } | { ok: false; error: BackupError };

export const succeed = <T>(value: T): BackupResult<T> => ({ ok: true, value });

export const fail = <T>(error: BackupError): BackupResult<T> => ({ ok: false, error });

export const notAllowed = (): BackupError => new BackupError('Not allowed', 'forbidden');

export const invalidInput = (issues: ReadonlyArray<v.BaseIssue<unknown>>): BackupError =>
  new BackupError('Invalid input', 'invalid', {
    issues: issues.map((issue) => ({ path: v.getDotPath(issue) ?? '', message: issueText(issue) })),
  });

/*
 * Runs the work and answers its result; a database or other error becomes a 'failed' refusal
 * holding the original, so nothing throws past the module's boundary.
 */
export const attempt = async <T>(
  work: () => Promise<BackupResult<T>>,
): Promise<BackupResult<T>> => {
  try {
    return await work();
  } catch (error) {
    return fail(
      new BackupError('The backup settings could not be read or written', 'failed', {
        cause: error,
      }),
    );
  }
};

// The value of a result, or throws its refusal for the route's onError (transport/errors.ts); a
// 'failed' refusal throws what it holds, so onError logs the cause and answers with the fixed text.
export const unwrapBackup = <T>(result: BackupResult<T>): T => {
  if (result.ok) return result.value;
  const { error } = result;
  throw error.kind === 'failed' && error.cause !== undefined ? error.cause : error;
};
