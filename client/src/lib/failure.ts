import type { BoardConflict, TaskView } from '@shared/validation/Board';
import { BoardConflictSchema } from '@shared/validation/Board';
import * as v from 'valibot';

/*
 * What a failed request means and how to word it. The board's panel, its composer and the Inbox's
 * approvals all show a failure through here, so the same failure reads the same way on every
 * screen and the browser's own wording ("Failed to fetch") never reaches one.
 */

interface HttpFailure {
  readonly status: number;
  readonly message: string;
  readonly body: unknown;
}

/**
 * The hub's answer when it refused a request, read off the error the shared request helper throws
 * (an ApiError: a numeric `status` and the answer's `body`). Read by shape, so this module does not
 * reach into a feature for the class.
 */
const httpFailureOf = (error: unknown): HttpFailure | null => {
  if (!(error instanceof Error) || !('status' in error) || typeof error.status !== 'number') {
    return null;
  }
  return {
    status: error.status,
    message: error.message,
    body: 'body' in error ? error.body : null,
  };
};

/**
 * A board 409 as `{ error, current }`: the message to show and the fresh row the hub holds for the
 * card or plan, read from the body the shared ApiError keeps. Null for any other failure,
 * including a 409 whose body is not that shape.
 */
export const conflictOf = (error: unknown): BoardConflict | null => {
  const failure = httpFailureOf(error);
  if (failure === null || failure.status !== 409) {
    return null;
  }
  const parsed = v.safeParse(BoardConflictSchema, failure.body);
  return parsed.success ? parsed.output : null;
};

/** The card a 409 carries, when it carries a card (a plan's conflict carries a plan). */
export const conflictCard = (error: unknown): TaskView | null => {
  const conflict = conflictOf(error);
  return conflict !== null && 'dependsOn' in conflict.current ? conflict.current : null;
};

export type FailureKind =
  /** The request never got an answer: nothing was sent, or nothing came back. */
  | 'unreachable'
  /** The hub answered with an error of its own. */
  | 'server'
  /** The hub refused the request; its message says why and is written to be shown. */
  | 'refused'
  /** Something else threw before an answer could be read. */
  | 'unknown';

export interface Failure {
  readonly kind: FailureKind;
  /** One or two sentences for the person, with what to do next. */
  readonly message: string;
}

/**
 * Sorts any thrown value into words for a person. The hub's refusals carry a message written to be
 * shown, so it is passed through; everything else gets copy that says what happened to the request
 * and whether it can be tried again.
 */
export const describeFailure = (error: unknown): Failure => {
  const http = httpFailureOf(error);
  if (http === null) {
    // fetch rejects with a TypeError when it cannot reach the server at all
    return error instanceof TypeError
      ? {
          kind: 'unreachable',
          message: 'The hub could not be reached, so nothing was sent. You can try again.',
        }
      : {
          kind: 'unknown',
          message:
            'That did not go through, and the hub’s answer could not be read. Nothing is confirmed saved; try again.',
        };
  }
  if (http.status >= 500) {
    return {
      kind: 'server',
      message: `The hub hit an error (${http.status}) and may not have finished. Try again; if it keeps failing, reload the page.`,
    };
  }
  return { kind: 'refused', message: http.message };
};
