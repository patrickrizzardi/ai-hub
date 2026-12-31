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
  /** No answer came back: the request may or may not have reached the hub, and may have been applied. */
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
  /**
   * Whether the write may have been applied anyway. A dropped connection or a hub error says
   * nothing about whether the hub committed, so a blind retry of a create could duplicate it.
   */
  readonly unconfirmed: boolean;
}

/**
 * Sorts any thrown value into words for a person. The hub's refusals carry a message written to be
 * shown, so it is passed through; everything else gets copy that says what happened to the request
 * and whether it can be tried again.
 */
export const describeFailure = (error: unknown): Failure => {
  const http = httpFailureOf(error);
  // fetch rejects with a TypeError when the connection fails, before the request or after the hub
  // committed it: either way no answer came back, so nothing is confirmed. The shared request
  // helper passes that on as an ApiError of status 0 (an HTTP answer has 100 to 599), read by shape.
  if (error instanceof TypeError || http?.status === 0) {
    return {
      kind: 'unreachable',
      unconfirmed: true,
      message:
        'The connection dropped before the hub answered, so this is not confirmed: it may or may not have gone through. Check before trying again.',
    };
  }
  if (http === null) {
    return {
      kind: 'unknown',
      unconfirmed: true,
      message:
        'The hub’s answer could not be read, so this is not confirmed: it may or may not have gone through. Check before trying again.',
    };
  }
  if (http.status >= 500) {
    return {
      kind: 'server',
      unconfirmed: true,
      message: `The hub hit an error (${http.status}) and may not have finished, so this is not confirmed. Check before trying again; if it keeps failing, reload the page.`,
    };
  }
  return { kind: 'refused', unconfirmed: false, message: http.message };
};

export const failureText = (query: { readonly error: unknown }): string | null =>
  query.error === null ? null : describeFailure(query.error).message;
