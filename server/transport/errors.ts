import { httpStatusCode } from 'yinzerflow';
import type { InternalHttpStatusCode } from 'yinzerflow';
import * as v from 'valibot';
import type { ErrorResponseBody } from '../../shared/validation/ErrorResponse';
import { BoardError } from '../modules/board/errors';
import { LibraryError } from '../modules/library/errors';
import { GitError } from '../modules/git/errors';

/*
 * What a failed request answers with, registered through the library's onError (app.ts). A handler
 * just throws; this decides the status and the body. Only messages written to be shown (ValiError
 * issues, LibraryError, BoardError, GitError) reach the client: anything else is logged by onError and
 * answered with a fixed text, so a stack trace, a SQL error or a file path never leaves the server.
 */

export interface ErrorResponse {
  status: InternalHttpStatusCode;
  body: ErrorResponseBody;
}

const libraryStatus: Record<LibraryError['kind'], InternalHttpStatusCode> = {
  notFound: httpStatusCode.notFound,
  conflict: httpStatusCode.conflict,
};

const boardStatus: Record<BoardError['kind'], InternalHttpStatusCode> = {
  notFound: httpStatusCode.notFound,
  invalid: httpStatusCode.badRequest,
  conflict: httpStatusCode.conflict,
};

// A clone that failed is answered as a bad request: the address or the server token's reach is
// what the caller can change. The library has no 502 or 503 in its status set. A server with no
// token is the server's own fault, so a 500 whose message says why. A workspace that could not be
// read is the project's state, which the caller can see and fix, so a bad request.
const gitStatus: Record<GitError['kind'], InternalHttpStatusCode> = {
  cloneFailed: httpStatusCode.badRequest,
  notConfigured: httpStatusCode.internalServerError,
  readFailed: httpStatusCode.badRequest,
};

export const toErrorResponse = (error: unknown): ErrorResponse => {
  if (error instanceof v.ValiError) {
    const issues: ReadonlyArray<v.BaseIssue<unknown>> = error.issues;
    return {
      status: httpStatusCode.badRequest,
      body: {
        error: 'Invalid input',
        issues: issues.map((issue) => ({
          path: v.getDotPath(issue) ?? '',
          message: issue.message,
        })),
      },
    };
  }
  if (error instanceof LibraryError) {
    return { status: libraryStatus[error.kind], body: { error: error.message } };
  }
  if (error instanceof BoardError) {
    return {
      status: boardStatus[error.kind],
      body: {
        error: error.message,
        ...(error.current === undefined ? {} : { current: error.current }),
      },
    };
  }
  if (error instanceof GitError) {
    return { status: gitStatus[error.kind], body: { error: error.message } };
  }
  return { status: httpStatusCode.internalServerError, body: { error: 'Something went wrong' } };
};

// True for the errors toErrorResponse answers with something specific; the rest are bugs to log.
export const isExpectedError = (error: unknown): boolean =>
  error instanceof v.ValiError ||
  error instanceof LibraryError ||
  error instanceof BoardError ||
  error instanceof GitError;
