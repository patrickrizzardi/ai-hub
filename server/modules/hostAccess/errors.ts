import * as v from 'valibot';

/*
 * How the host access module reports a refusal: as a value, never thrown across the module's
 * boundary (every exported function answers a HostAccessResult). `kind` is what the transport maps
 * to a status (transport/errors.ts): 'forbidden' (403) a user who is not the hub admin; 'notFound'
 * (404) a command that does not exist and one that belongs to someone else, which look the same on
 * purpose; 'invalid' (400) input that fails its schema; 'conflict' (409) a command that has already
 * ended, which never changes again; and 'failed' (500) a database or other error the caller cannot
 * act on, with the original in `cause` for the transport to log, never to show. No message holds a
 * command, an output or a secret value.
 */
export type HostAccessErrorKind = 'forbidden' | 'notFound' | 'invalid' | 'conflict' | 'failed';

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

export type HostAccessResult<T> = { ok: true; value: T } | { ok: false; error: HostAccessError };

export const succeed = <T>(value: T): HostAccessResult<T> => ({ ok: true, value });

export const fail = <T>(error: HostAccessError): HostAccessResult<T> => ({ ok: false, error });

export const notHubAdmin = (): HostAccessError =>
  new HostAccessError('Only the hub admin can use host access', 'forbidden');

export const noSuchCommand = (): HostAccessError =>
  new HostAccessError('No such host command', 'notFound');

export const alreadyEnded = (): HostAccessError =>
  new HostAccessError('This host command has already ended', 'conflict');

/*
 * Runs the work and answers its result. A HostAccessError thrown inside it becomes that refusal;
 * anything else (a database error) becomes a 'failed' refusal holding the original, so nothing
 * throws past the module's boundary.
 */
export const attempt = async <T>(work: () => Promise<T>): Promise<HostAccessResult<T>> => {
  try {
    return succeed(await work());
  } catch (error) {
    if (error instanceof HostAccessError) return fail(error);
    return fail(
      new HostAccessError('The host command log could not be read or written', 'failed', {
        cause: error,
      }),
    );
  }
};

/*
 * The value of a result, or throws its refusal, for a caller with no value path (a route, whose
 * onError turns the throw into a response). A 'failed' refusal throws what it holds (the database's
 * own error), so onError logs the cause and answers with the fixed text.
 */
export const unwrapHostAccess = <T>(result: HostAccessResult<T>): T => {
  if (result.ok) return result.value;
  const { error } = result;
  throw error.kind === 'failed' && error.cause !== undefined ? error.cause : error;
};

// Parses input through a schema and answers the output, or the refusal naming each failing field.
export const parseInput = <TSchema extends v.GenericSchema>(
  schema: TSchema,
  input: unknown,
): HostAccessResult<v.InferOutput<TSchema>> => {
  const parsed = v.safeParse(schema, input);
  return parsed.success
    ? succeed(parsed.output)
    : fail(
        new HostAccessError('Invalid input', 'invalid', {
          issues: parsed.issues.map((issue) => ({
            path: v.getDotPath(issue) ?? '',
            message: issue.message,
          })),
        }),
      );
};
