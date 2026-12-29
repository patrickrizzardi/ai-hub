import { resultKit } from '../validation';
import type { KitResult } from '../validation';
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

export type NoteResult<T> = KitResult<NoteError, T>;

const kit = resultKit(NoteError, 'Notes could not be read or written');

export const { succeed, fail, invalidInput, parseInput, attempt } = kit;

export const unwrapNote = kit.unwrap;

export const noSuchNote = (): NoteError => new NoteError('No such note', 'notFound');

export const invalidField = (path: string, message: string): NoteError =>
  new NoteError('Invalid input', 'invalid', { issues: [{ path, message }] });
