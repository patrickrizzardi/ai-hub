import { resultKit } from '../validation';
import type { KitResult } from '../validation';
import { UUID_PATTERN } from '../../../shared/utils/patterns';

/*
 * How the artifacts module reports a refusal: as a value, never thrown across its boundary (every
 * exported function answers an ArtifactResult). `kind` is what the transport maps to a status
 * (transport/errors.ts): 'notFound' (404) covers an artifact, frame or mark that does not exist and
 * one that belongs to someone else, which are indistinguishable on purpose; 'invalid' (400) a body
 * or query that is malformed, naming each failing field in `issues`; 'conflict' (409) a mark that
 * was already sent to an agent; 'failed' (500) a database error the user cannot act on, with the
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

export type ArtifactResult<T> = KitResult<ArtifactError, T>;

const kit = resultKit(ArtifactError, 'Artifacts could not be read or written');

export const { succeed, fail, invalidInput, parseInput, attempt } = kit;

export const unwrapArtifact = kit.unwrap;

export const noSuchArtifact = (): ArtifactError =>
  new ArtifactError('No such artifact', 'notFound');

export const noSuchFrame = (message = 'No such frame in this artifact'): ArtifactError =>
  new ArtifactError(message, 'notFound');

export const noSuchMark = (): ArtifactError => new ArtifactError('No such mark', 'notFound');

const UUID = UUID_PATTERN;

// An id that is not a uuid names no artifact; refused here because the database would answer a
// malformed uuid with an error of its own, which would read as a failure.
export const checkArtifactId = (id: string): void => {
  if (!UUID.test(id)) throw noSuchArtifact();
};

export const invalidField = (path: string, message: string): ArtifactError =>
  new ArtifactError('Invalid input', 'invalid', { issues: [{ path, message }] });
