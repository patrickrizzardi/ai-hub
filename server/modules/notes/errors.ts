import * as v from 'valibot';
import { issueText } from '../validation/issueText';
import type { NoteView } from '../../../shared/validation/Note';
import type { NoteCleanupView } from '../../../shared/validation/NoteCleanup';

/*
 * How the notes module reports a refusal: as a value, never thrown across the module's boundary
 * (every exported function answers a NoteResult). `kind` is what the transport maps to a status
 * (transport/errors.ts): 'notFound' (404) covers a note that does not exist and one that belongs to
 * someone else, which are indistinguishable on purpose; 'invalid' (400) a body that is malformed or
 * names an agent, project or role the user does not have; 'conflict' (409) a write made on an
 * out-of-date copy, which carries `current`, the note (for an approval of a notes cleanup, the cleanup) as it is now, for the client to swap in; and
 * 'failed' (500) a database or other error the user cannot act on, with the original in `cause` for
 * the transport to log, never to show.
 */
export type NoteErrorKind = 'notFound' | 'invalid' | 'conflict' | 'failed';

export interface NoteIssue {
  path: string;
  message: string;
}

export class NoteError extends Error {
  readonly kind: NoteErrorKind;
  readonly issues: ReadonlyArray<NoteIssue>;
  readonly current: NoteView | NoteCleanupView | undefined;

  constructor(
    message: string,
    kind: NoteErrorKind,
    extra: {
      issues?: ReadonlyArray<NoteIssue>;
      current?: NoteView | NoteCleanupView;
      cause?: unknown;
    } = {},
  ) {
    super(message, extra.cause === undefined ? {} : { cause: extra.cause });
    this.kind = kind;
    this.issues = extra.issues ?? [];
    this.current = extra.current;
  }
}

export type NoteResult<T> = { ok: true; value: T } | { ok: false; error: NoteError };

export const succeed = <T>(value: T): NoteResult<T> => ({ ok: true, value });

export const fail = <T>(error: NoteError): NoteResult<T> => ({ ok: false, error });

export const noSuchNote = (): NoteError => new NoteError('No such note', 'notFound');

export const invalidField = (path: string, message: string): NoteError =>
  new NoteError('Invalid input', 'invalid', { issues: [{ path, message }] });

// A schema's refusal as a 400's list of issues, each by its dotted path.
export const invalidInput = (issues: ReadonlyArray<v.BaseIssue<unknown>>): NoteError =>
  new NoteError('Invalid input', 'invalid', {
    issues: issues.map((issue) => ({ path: v.getDotPath(issue) ?? '', message: issueText(issue) })),
  });

/*
 * Runs the work and answers its result. A NoteError thrown inside it (the module throws one to
 * abandon a transaction, so nothing half-written commits) becomes that refusal; anything else
 * (a database error) becomes a 'failed' refusal holding the original, so nothing throws past the
 * module's boundary.
 */
export const attempt = async <T>(work: () => Promise<T>): Promise<NoteResult<T>> => {
  try {
    return succeed(await work());
  } catch (error) {
    if (error instanceof NoteError) return fail(error);
    return fail(new NoteError('Notes could not be read or written', 'failed', { cause: error }));
  }
};

/*
 * The value of a result, or throws its refusal, for a caller with no value path (a route, whose
 * onError turns the throw into a response, or the prompt's note read). A 'failed' refusal throws
 * what it holds (the database's own error), so onError logs the cause and answers with the fixed text.
 */
export const unwrapNote = <T>(result: NoteResult<T>): T => {
  if (result.ok) return result.value;
  const { error } = result;
  throw error.kind === 'failed' && error.cause !== undefined ? error.cause : error;
};

// Parses input through a schema and answers the output, or the refusal naming each failing field.
export const parseInput = <TSchema extends v.GenericSchema>(
  schema: TSchema,
  input: unknown,
): NoteResult<v.InferOutput<TSchema>> => {
  const parsed = v.safeParse(schema, input);
  return parsed.success ? succeed(parsed.output) : fail(invalidInput(parsed.issues));
};
