import { httpStatusCode } from 'yinzerflow';
import type { InternalHttpStatusCode } from 'yinzerflow';
import * as v from 'valibot';
import type { ErrorResponseBody } from '../../shared/validation/ErrorResponse';
import { ArtifactError } from '../modules/artifacts/errors';
import { AuthError } from '../modules/auth/errors';
import { BackupError } from '../modules/backup/errors';
import { BoardError } from '../modules/board/errors';
import { DoorVerdictError } from '../modules/doorVerdict/errors';
import { EditorError } from '../modules/editor/errors';
import { HostAccessError } from '../modules/hostAccess/errors';
import { ServersError } from '../modules/hostAccess/serversErrors';
import { LibraryError } from '../modules/library/errors';
import { McpConnectError } from '../modules/mcp/errors';
import { NoteError } from '../modules/notes/errors';
import { GitError } from '../modules/git/errors';
import { ImageError } from '../modules/images/errors';
import { SecretsError } from '../modules/secrets/errors';
import { ServicesError } from '../modules/services/errors';
import { ServiceStartError } from '../modules/services/startError';
import { SchedulerError } from '../modules/scheduler/errors';
import { QuestionError } from '../modules/sessions/questionError';
import { ReactionError } from '../modules/sessions/reactions/errors';
import { WalkthroughError } from '../modules/sessions/walkthroughs/errors';
import { RuleSyncError } from '../modules/rulesSync/errors';
import { ToolchainsError } from '../modules/toolchains/errors';

/*
 * What a failed request answers with, registered through the library's onError (app.ts). A handler
 * just throws; this decides the status and the body. Only messages written to be shown (ValiError
 * issues, AuthError, BackupError, LibraryError, NoteError, BoardError, GitError, SecretsError, ServicesError, ToolchainsError, RuleSyncError, ServersError, EditorError, ImageError, DoorVerdictError, HostAccessError, ArtifactError, QuestionError, ReactionError, SchedulerError, McpConnectError) reach the client: anything else is logged by onError and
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

const noteStatus: Record<Exclude<NoteError['kind'], 'failed'>, InternalHttpStatusCode> = {
  notFound: httpStatusCode.notFound,
  invalid: httpStatusCode.badRequest,
  conflict: httpStatusCode.conflict,
};

const artifactStatus: Record<Exclude<ArtifactError['kind'], 'failed'>, InternalHttpStatusCode> = {
  notFound: httpStatusCode.notFound,
  invalid: httpStatusCode.badRequest,
  conflict: httpStatusCode.conflict,
};

const secretsStatus: Record<SecretsError['kind'], InternalHttpStatusCode> = {
  notFound: httpStatusCode.notFound,
  invalid: httpStatusCode.badRequest,
  conflict: httpStatusCode.conflict,
};

// A clone that failed is answered as a bad request: the address or the token's reach is what the
// caller can change. The library has no 502 or 503 in its status set. A user with no GitHub token
// saved is a conflict with their own state, which they fix in Settings › Secrets.
// A worktree's git (git/repoGit.ts) runs inside hub tools, an Inbox approval, and the owner's
// commit and discard from the Editor (worktrees/ownerChanges.ts); a refusal that reaches a route is
// a conflict with the repository's state.
const gitStatus: Record<GitError['kind'], InternalHttpStatusCode> = {
  noToken: httpStatusCode.conflict,
  repoRefused: httpStatusCode.conflict,
  worktreeFailed: httpStatusCode.conflict,
  remoteFailed: httpStatusCode.conflict,
};

// A service start that failed is a conflict with the instance's state, its log lines the reasons;
// the daemon refusing or not answering (DaemonError) and a state the instance cannot leave that way
// (InvalidTransition) are too, both ServicesErrors: the library has no 503.
const servicesStatus: Record<ServicesError['kind'], InternalHttpStatusCode> = {
  notFound: httpStatusCode.notFound,
  invalid: httpStatusCode.badRequest,
  conflict: httpStatusCode.conflict,
};

const toolchainsStatus: Record<ToolchainsError['kind'], InternalHttpStatusCode> = {
  notFound: httpStatusCode.notFound,
  invalid: httpStatusCode.badRequest,
  conflict: httpStatusCode.conflict,
};

const ruleSyncStatus: Record<RuleSyncError['kind'], InternalHttpStatusCode> = {
  notFound: httpStatusCode.notFound,
  invalid: httpStatusCode.badRequest,
  conflict: httpStatusCode.conflict,
};

// A sign-in refused is a 401 whatever the reason, so sign-in never says whether the email has an
// account. Sign-up does say when it is open (http/auth.ts SIGN_UP_OPEN, closed today): a taken email is
// a 409, so whoever signs up with an address that has an account is told to sign in instead.
// A wrong current password on a password change is a 400 under its field, not a 401: the caller
// is signed in, and a 401 would read as a lost session.
const authStatus: Record<AuthError['kind'], InternalHttpStatusCode> = {
  invalidCredentials: httpStatusCode.unauthorized,
  conflict: httpStatusCode.conflict,
  wrongPassword: httpStatusCode.badRequest,
  signedOut: httpStatusCode.unauthorized,
};

const serversStatus: Record<ServersError['kind'], InternalHttpStatusCode> = {
  notFound: httpStatusCode.notFound,
  invalid: httpStatusCode.badRequest,
  conflict: httpStatusCode.conflict,
  upstream: httpStatusCode.badGateway,
  timeout: httpStatusCode.gatewayTimeout,
};

const mcpConnectStatus: Record<McpConnectError['kind'], InternalHttpStatusCode> = {
  invalid: httpStatusCode.badRequest,
  conflict: httpStatusCode.conflict,
  unreachable: httpStatusCode.badGateway,
};

const editorStatus: Record<EditorError['kind'], InternalHttpStatusCode> = {
  notFound: httpStatusCode.notFound,
  conflict: httpStatusCode.conflict,
};

const imageStatus: Record<ImageError['kind'], InternalHttpStatusCode> = {
  invalid: httpStatusCode.badRequest,
  notFound: httpStatusCode.notFound,
  conflict: httpStatusCode.conflict,
};

const hostAccessStatus: Record<HostAccessError['kind'], InternalHttpStatusCode> = {
  notFound: httpStatusCode.notFound,
  invalid: httpStatusCode.badRequest,
  conflict: httpStatusCode.conflict,
  failed: httpStatusCode.internalServerError,
};

const schedulerStatus: Record<SchedulerError['kind'], InternalHttpStatusCode> = {
  notFound: httpStatusCode.notFound,
  invalid: httpStatusCode.badRequest,
  conflict: httpStatusCode.conflict,
};

const doorVerdictStatus: Record<DoorVerdictError['kind'], InternalHttpStatusCode> = {
  notFound: httpStatusCode.notFound,
  conflict: httpStatusCode.conflict,
  unavailable: httpStatusCode.badGateway,
};

const questionStatus: Record<QuestionError['kind'], InternalHttpStatusCode> = {
  invalid: httpStatusCode.badRequest,
  notFound: httpStatusCode.notFound,
  conflict: httpStatusCode.conflict,
};

const reactionStatus: Record<ReactionError['kind'], InternalHttpStatusCode> = {
  invalid: httpStatusCode.badRequest,
  notFound: httpStatusCode.notFound,
  conflict: httpStatusCode.conflict,
};

const walkthroughStatus: Record<WalkthroughError['kind'], InternalHttpStatusCode> = {
  invalid: httpStatusCode.badRequest,
  notFound: httpStatusCode.notFound,
  conflict: httpStatusCode.conflict,
};

// A services refusal's answer; a failed start answers with its scrubbed log lines too.
const servicesResponse = (error: ServicesError): ErrorResponse => {
  const started = error instanceof ServiceStartError ? error : null;
  return {
    status: servicesStatus[error.kind],
    body: {
      error: error.message,
      ...(error.code === undefined ? {} : { code: error.code }),
      ...(error.issues.length === 0 ? {} : { issues: [...error.issues] }),
      ...(error.detail === null ? {} : { detail: error.detail }),
      ...(started !== null && started.logLines.length > 0
        ? { reasons: [...started.logLines] }
        : {}),
      ...(error instanceof ServiceStartError ? { instanceKept: error.instanceKept } : {}),
    },
  };
};

const questionResponse = (error: QuestionError): ErrorResponse => ({
  status: questionStatus[error.kind],
  body: {
    error: error.message,
    ...(error.current === undefined ? {} : { current: error.current }),
  },
});

const reactionResponse = (error: ReactionError): ErrorResponse => ({
  status: reactionStatus[error.kind],
  body: {
    error: error.message,
    ...(error.code === undefined ? {} : { code: error.code }),
  },
});

const walkthroughResponse = (error: WalkthroughError): ErrorResponse => ({
  status: walkthroughStatus[error.kind],
  body: {
    error: error.message,
    ...(error.code === undefined ? {} : { code: error.code }),
  },
});

// A 'failed' HostAccessError never reaches here: the route throws the error it holds instead.
const hostAccessResponse = (error: HostAccessError): ErrorResponse =>
  error.kind === 'failed'
    ? { status: httpStatusCode.internalServerError, body: { error: 'Something went wrong' } }
    : {
        status: hostAccessStatus[error.kind],
        body: {
          error: error.message,
          ...(error.issues.length === 0 ? {} : { issues: [...error.issues] }),
        },
      };

// A 'failed' ArtifactError never reaches here: the route throws the error it holds instead.
const artifactResponse = (error: ArtifactError): ErrorResponse =>
  error.kind === 'failed'
    ? { status: httpStatusCode.internalServerError, body: { error: 'Something went wrong' } }
    : {
        status: artifactStatus[error.kind],
        body: {
          error: error.message,
          ...(error.issues.length === 0 ? {} : { issues: [...error.issues] }),
        },
      };

// A 'failed' BackupError never reaches here: the route throws the error it holds instead. A
// 'forbidden' one answers the same fixed text for every backup route and every state.
const backupResponse = (error: BackupError): ErrorResponse => {
  if (error.kind === 'forbidden') {
    return { status: httpStatusCode.forbidden, body: { error: 'Not allowed' } };
  }
  if (error.kind === 'invalid') {
    return {
      status: httpStatusCode.badRequest,
      body: { error: error.message, issues: [...error.issues] },
    };
  }
  return { status: httpStatusCode.internalServerError, body: { error: 'Something went wrong' } };
};

// The answers for the toolchains, servers, editor, image, host access and question refusals, and the fixed
// text for anything else; split from toErrorResponse to keep each function within the lint limit.
const laterModulesResponse = (error: unknown): ErrorResponse => {
  if (error instanceof ToolchainsError) {
    return {
      status: toolchainsStatus[error.kind],
      body: { error: error.message, code: error.code },
    };
  }
  if (error instanceof RuleSyncError) {
    return {
      status: ruleSyncStatus[error.kind],
      body: {
        error: error.message,
        code: error.code,
        ...(error.issues.length === 0 ? {} : { issues: [...error.issues] }),
      },
    };
  }
  if (error instanceof ServersError) {
    return {
      status: serversStatus[error.kind],
      body: { error: error.message, code: error.code },
    };
  }
  if (error instanceof McpConnectError) {
    return { status: mcpConnectStatus[error.kind], body: { error: error.message } };
  }
  if (error instanceof EditorError) {
    return { status: editorStatus[error.kind], body: { error: error.message } };
  }
  if (error instanceof ImageError) {
    return { status: imageStatus[error.kind], body: { error: error.message } };
  }
  if (error instanceof DoorVerdictError) {
    return { status: doorVerdictStatus[error.kind], body: { error: error.message } };
  }
  if (error instanceof BackupError) return backupResponse(error);
  if (error instanceof HostAccessError) return hostAccessResponse(error);
  if (error instanceof ArtifactError) return artifactResponse(error);
  if (error instanceof QuestionError) return questionResponse(error);
  if (error instanceof ReactionError) return reactionResponse(error);
  if (error instanceof WalkthroughError) return walkthroughResponse(error);
  if (error instanceof SchedulerError) {
    return {
      status: schedulerStatus[error.kind],
      body: {
        error: error.message,
        ...(error.issues.length === 0 ? {} : { issues: [...error.issues] }),
      },
    };
  }
  return { status: httpStatusCode.internalServerError, body: { error: 'Something went wrong' } };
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
  if (error instanceof AuthError) {
    return {
      status: authStatus[error.kind],
      body:
        error.field === undefined
          ? { error: error.message }
          : { error: 'Invalid input', issues: [{ path: error.field, message: error.message }] },
    };
  }
  if (error instanceof LibraryError) {
    return { status: libraryStatus[error.kind], body: { error: error.message } };
  }
  if (error instanceof NoteError) {
    // a 'failed' NoteError never reaches here: the route throws the error it holds instead
    if (error.kind === 'failed') {
      return {
        status: httpStatusCode.internalServerError,
        body: { error: 'Something went wrong' },
      };
    }
    return {
      status: noteStatus[error.kind],
      body: {
        error: error.message,
        ...(error.issues.length === 0 ? {} : { issues: [...error.issues] }),
        ...(error.current === undefined ? {} : { current: error.current }),
      },
    };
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
  if (error instanceof SecretsError) {
    return {
      status: secretsStatus[error.kind],
      body: {
        error: error.message,
        ...(error.reasons.length === 0 ? {} : { reasons: [...error.reasons] }),
      },
    };
  }
  if (error instanceof ServicesError) return servicesResponse(error);
  return laterModulesResponse(error);
};

// True for the errors toErrorResponse answers with something specific; the rest are bugs to log.
export const isExpectedError = (error: unknown): boolean =>
  error instanceof v.ValiError ||
  error instanceof AuthError ||
  error instanceof BackupError ||
  error instanceof LibraryError ||
  error instanceof NoteError ||
  error instanceof BoardError ||
  error instanceof GitError ||
  error instanceof SecretsError ||
  error instanceof ServicesError ||
  error instanceof ToolchainsError ||
  error instanceof ServersError ||
  error instanceof EditorError ||
  error instanceof ImageError ||
  error instanceof DoorVerdictError ||
  error instanceof HostAccessError ||
  error instanceof ArtifactError ||
  error instanceof QuestionError ||
  error instanceof ReactionError ||
  error instanceof WalkthroughError ||
  error instanceof SchedulerError;
