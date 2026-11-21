import * as v from 'valibot';

/*
 * How the artifacts module reports a refusal: as a value, never thrown across its boundary (every
 * exported function answers an ArtifactResult). `kind` is what the transport maps to a status
 * (transport/errors.ts): 'notFound' (404) covers an artifact, board, frame or mark that does not exist and one
 * that belongs to someone else, which are indistinguishable on purpose; 'invalid' (400) a body or
 * query that is malformed, naming each failing field in `issues`; 'conflict' (409) a mark that
 * was already sent to an agent, or an artifact that already sits on the board; 'failed' (500) a database error the user cannot act on, with the
 * original in `cause` for the transport to log, never to show. The agent tools show `message` and
 * the issues to the agent.
 */
export type ArtifactErrorKind = 'notFound' | 'invalid' | 'conflict' | 'failed';

export interface ArtifactIssue {
  path: string;
  message: string;
}

export class ArtifactError extends Error {
  readonly kind: ArtifactErrorKind;
  readonly issues: ReadonlyArray<ArtifactIssue>;

  constructor(
    message: string,
    kind: ArtifactErrorKind,
    extra: { issues?: ReadonlyArray<ArtifactIssue>; cause?: unknown } = {},
  ) {
    super(message, extra.cause === undefined ? {} : { cause: extra.cause });
    this.kind = kind;
    this.issues = extra.issues ?? [];
  }
}

export type ArtifactResult<T> = { ok: true; value: T } | { ok: false; error: ArtifactError };

export const succeed = <T>(value: T): ArtifactResult<T> => ({ ok: true, value });

export const fail = <T>(error: ArtifactError): ArtifactResult<T> => ({ ok: false, error });

export const noSuchArtifact = (): ArtifactError =>
  new ArtifactError('No such artifact', 'notFound');

export const noSuchBoard = (): ArtifactError => new ArtifactError('No such board', 'notFound');

export const noSuchFrame = (): ArtifactError =>
  new ArtifactError('That artifact is not a frame of this board', 'notFound');

export const noSuchMark = (): ArtifactError => new ArtifactError('No such mark', 'notFound');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// An id that is not a uuid names no artifact; refused here because the database would answer a
// malformed uuid with an error of its own, which would read as a failure.
export const checkArtifactId = (id: string): void => {
  if (!UUID.test(id)) throw noSuchArtifact();
};

// The same for a board id.
export const checkBoardId = (id: string): void => {
  if (!UUID.test(id)) throw noSuchBoard();
};

export const invalidField = (path: string, message: string): ArtifactError =>
  new ArtifactError('Invalid input', 'invalid', { issues: [{ path, message }] });

// A schema's refusal as a 400's list of issues, each by its dotted path.
export const invalidInput = (issues: ReadonlyArray<v.BaseIssue<unknown>>): ArtifactError =>
  new ArtifactError('Invalid input', 'invalid', {
    issues: issues.map((issue) => ({ path: v.getDotPath(issue) ?? '', message: issue.message })),
  });

// Parses input through a schema and answers the output, or the refusal naming each failing field.
export const parseInput = <TSchema extends v.GenericSchema>(
  schema: TSchema,
  input: unknown,
): ArtifactResult<v.InferOutput<TSchema>> => {
  const parsed = v.safeParse(schema, input);
  return parsed.success ? succeed(parsed.output) : fail(invalidInput(parsed.issues));
};

/*
 * Runs the work and answers its result. An ArtifactError thrown inside it (the module throws one to
 * abandon a transaction, so nothing half-written commits) becomes that refusal; anything else (a
 * database error) becomes a 'failed' refusal holding the original, so nothing throws past the
 * module's boundary.
 */
export const attempt = async <T>(work: () => Promise<T>): Promise<ArtifactResult<T>> => {
  try {
    return succeed(await work());
  } catch (error) {
    if (error instanceof ArtifactError) return fail(error);
    return fail(
      new ArtifactError('Artifacts could not be read or written', 'failed', { cause: error }),
    );
  }
};

/*
 * The value of a result, or throws its refusal, for a caller with no value path (a route, whose
 * onError turns the throw into a response). A 'failed' refusal throws what it holds (the
 * database's own error), so onError logs the cause and answers with the fixed text.
 */
export const unwrapArtifact = <T>(result: ArtifactResult<T>): T => {
  if (result.ok) return result.value;
  const { error } = result;
  throw error.kind === 'failed' && error.cause !== undefined ? error.cause : error;
};
