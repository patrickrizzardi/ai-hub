import type { SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import type { RunErrorKind } from '../../../shared/validation/Run';
import { cutCodePoints } from '../cutCodePoints';

/*
 * Why a run failed, from the two places the hub learns it: an error a run threw (the agent process
 * died, the stream ended with no result, the stall watchdog's kill) and an error result message
 * from the agent (an API error, the turn limit, a context that no longer fits).
 *
 * classifyRunError is the one place either becomes the closed kind stored on the run
 * (shared/validation/Run.ts runErrorKinds) and a `detail`: one short line safe to show the owner and
 * the dispatching agent. An error carries SQL, file paths and the agent's stderr, so the detail is
 * built only from this file's own wording plus numbers and names taken from a closed shape (an HTTP
 * status, an exit code, a signal name, the SDK's terminal reason); no text of the error is ever
 * copied into it, and it is cut to DETAIL_MAX_LENGTH characters. The real error is logged where the
 * run catches it (execute.ts), never stored. The one detail that is longer is a `service` failure's
 * (SERVICE_DETAIL_MAX_LENGTH): the hub writes it from a start that failed, with the container's last
 * log lines, scrubbed, which are what says why (claude/turnAccess.ts turnServices).
 *
 * A thrown error is read by its structure only: a TurnError's kind, the `errorClass` the SDK stamps
 * on the errors it throws (process_exited_nonzero with an `exitCode`, process_killed_by_signal with a
 * `signal`, aborted), and a numeric HTTP `status`. Its message is never copied, since a database
 * error could say anything; it is only tested against the one pattern that names a missing
 * conversation, which chooses the kind and adds no text. An error that matches nothing says what it
 * was by closed shapes alone: its constructor name, its `errorClass` and its errno-style `code`,
 * each kept only when it has the form of an identifier (see unexpectedFailure). A result message is read by its `api_error_status`, `terminal_reason` and
 * `subtype`, then by the API's own error names in its text (`errors`, or `result` on a success that
 * ended on an API error), which only choose the kind.
 */

export interface RunFailure {
  kind: RunErrorKind;
  detail: string;
}

export const DETAIL_MAX_LENGTH = 200;
export const SERVICE_DETAIL_MAX_LENGTH = 1000;

// What the hub shows for an error it can say nothing about; the wording the owner saw before kinds.
export const UNKNOWN_FAILURE: RunFailure = { kind: 'unknown', detail: 'The run failed' };

/*
 * A failure whose message the hub wrote and is safe to show a client: it is sent as the error
 * event's message as written. Any other error reaches the client as the classifier's detail only,
 * because database and SDK errors carry SQL and file paths. `kind` is what the run records.
 */
export class TurnError extends Error {
  override readonly name = 'TurnError';
  readonly kind: RunErrorKind;

  constructor(message: string, options: { kind: RunErrorKind; cause?: unknown }) {
    super(message, { cause: options.cause });
    this.kind = options.kind;
  }
}

type ResultKind =
  | 'overloaded'
  | 'rate_limit'
  | 'auth'
  | 'context_overflow'
  | 'max_turns'
  | 'api_error'
  | 'tool_error';

const RESULT_DETAILS: Record<ResultKind, string> = {
  overloaded: 'API overloaded',
  rate_limit: 'rate limited by the API',
  auth: 'the API refused the credentials',
  context_overflow: "the conversation is too long for the model's context window",
  max_turns: 'stopped after hitting the max turns limit',
  api_error: 'API error',
  tool_error: 'stopped after repeated malformed tool calls',
};

// The kinds an HTTP status names on its own; any other status from 400 up is a plain api_error.
const STATUS_KINDS: Readonly<Record<number, ResultKind>> = {
  401: 'auth',
  403: 'auth',
  413: 'context_overflow',
  429: 'rate_limit',
  529: 'overloaded',
};

// The API's own names for its errors, which an error result carries as text.
const TEXT_KINDS: ReadonlyArray<readonly [RegExp, ResultKind]> = [
  [/overloaded/i, 'overloaded'],
  [/rate_limit|rate limit|usage limit|too many requests/i, 'rate_limit'],
  [
    /authentication|unauthorized|invalid api key|invalid x-api-key|oauth token|please run \/login/i,
    'auth',
  ],
  [/prompt is too long|input is too long|context window|context length/i, 'context_overflow'],
];

// The terminal reasons that name a kind. The others fall through to the status, the text and last
// to unknown.
const REASON_KINDS: Readonly<Record<string, ResultKind>> = {
  prompt_too_long: 'context_overflow',
  max_turns: 'max_turns',
  blocking_limit: 'rate_limit',
  malformed_tool_use_exhausted: 'tool_error',
  api_error: 'api_error',
  model_error: 'api_error',
  image_error: 'api_error',
};

const MISSING_CONVERSATION = /no conversation found with session id/i;

const CONVERSATION_MISSING_FAILURE: RunFailure = {
  kind: 'conversation_missing',
  detail:
    "the agent runtime no longer has this session's saved conversation, so it cannot resume it",
};

// The startup failures that are the account's credentials; every other startup failure is unknown.
const STARTUP_AUTH = new Set(['gateway_signin_required', 'gateway_access_denied']);

const bounded = (text: string, max = DETAIL_MAX_LENGTH): string => {
  const kept = cutCodePoints(text, max);
  if (!kept.cut) return text;
  return `${cutCodePoints(text, max - 1).text}…`;
};

const maxFor = (kind: RunErrorKind): number =>
  kind === 'service' ? SERVICE_DETAIL_MAX_LENGTH : DETAIL_MAX_LENGTH;

// A name from a closed set the SDK defines (a terminal reason, a subtype), or null for anything
// that does not look like one, so a made-up value cannot carry text into a detail.
const token = (value: unknown): string | null =>
  typeof value === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(value) ? value : null;

const httpStatus = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599
    ? value
    : null;

const field = (source: object, key: string): unknown =>
  Object.hasOwn(source, key) ? Reflect.get(source, key) : undefined;

// The free text of an error result, which only chooses the kind. It reads whatever the CLI sent: the
// list may be missing, so this never throws.
const textOf = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value.filter((line): line is string => typeof line === 'string').join('\n');
};

const resultFailure = (kind: ResultKind, status: number | null): RunFailure => ({
  kind,
  detail: status === null ? RESULT_DETAILS[kind] : `${RESULT_DETAILS[kind]} (${status})`,
});

const classifyStatus = (status: number | null): RunFailure | null => {
  if (status === null || status < 400) return null;
  return resultFailure(STATUS_KINDS[status] ?? 'api_error', status);
};

const unexpectedFailure = (error: object): RunFailure => {
  const name = error instanceof Error ? error.name : null;
  const code = field(error, 'code');
  const shapes = [
    typeof name === 'string' && /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(name) ? name : null,
    token(field(error, 'errorClass')),
    typeof code === 'string' && /^[A-Z0-9_]{2,30}$/.test(code) ? code : null,
  ].filter((shape): shape is string => shape !== null);
  return {
    kind: 'unknown',
    detail:
      shapes.length === 0
        ? UNKNOWN_FAILURE.detail
        : `the run failed on an unexpected error (${shapes.join(', ')})`,
  };
};

const classifyThrown = (error: unknown): RunFailure => {
  if (error instanceof TurnError) {
    return { kind: error.kind, detail: bounded(error.message, maxFor(error.kind)) };
  }
  if (typeof error !== 'object' || error === null) return UNKNOWN_FAILURE;
  const errorClass = field(error, 'errorClass');
  if (errorClass === 'process_exited_nonzero') {
    const code = field(error, 'exitCode');
    return {
      kind: 'crash',
      detail:
        typeof code === 'number' && Number.isInteger(code)
          ? `the agent process exited with code ${code}`
          : 'the agent process exited with an error',
    };
  }
  if (errorClass === 'process_killed_by_signal') {
    const signal = field(error, 'signal');
    return {
      kind: 'crash',
      detail:
        typeof signal === 'string' && /^SIG[A-Z0-9]{1,8}$/.test(signal)
          ? `the agent process was killed by ${signal}`
          : 'the agent process was killed',
    };
  }
  if (errorClass === 'aborted') return { kind: 'unknown', detail: 'the run was aborted' };
  if (error instanceof Error && MISSING_CONVERSATION.test(error.message)) {
    return CONVERSATION_MISSING_FAILURE;
  }
  return classifyStatus(httpStatus(field(error, 'status'))) ?? unexpectedFailure(error);
};

const classifyResult = (result: SDKResultMessage): RunFailure => {
  const status = httpStatus(result.subtype === 'success' ? result.api_error_status : null);
  const reason = token(result.terminal_reason);
  const subtype = token(result.subtype);
  const text = textOf(result.subtype === 'success' ? result.result : result.errors);
  const startup = result.subtype === 'success' ? null : token(result.startup_failure_reason);

  if (startup !== null) {
    return STARTUP_AUTH.has(startup)
      ? resultFailure('auth', null)
      : { kind: 'unknown', detail: `the agent process could not start (${startup})` };
  }
  if (result.subtype === 'error_max_turns') return resultFailure('max_turns', null);
  // the terminal reasons that say more than the status does
  const reasonKind = reason === null ? undefined : REASON_KINDS[reason];
  if (reasonKind !== undefined && reasonKind !== 'api_error') {
    return resultFailure(reasonKind, status);
  }
  const named = classifyStatus(status);
  if (named !== null && named.kind !== 'api_error') return named;
  if (MISSING_CONVERSATION.test(text)) return CONVERSATION_MISSING_FAILURE;
  const byText = TEXT_KINDS.find(([pattern]) => pattern.test(text));
  if (byText !== undefined) return resultFailure(byText[1], status);
  if (named !== null || reasonKind === 'api_error') return resultFailure('api_error', status);
  const why = reason ?? (subtype === 'success' ? null : subtype);
  return {
    kind: 'unknown',
    detail: why === null ? 'the run ended with an error' : `the run ended with an error (${why})`,
  };
};

// The kind and the safe-to-show detail of a failed run, from the error it threw or the error result
// the agent returned.
export const classifyRunError = (
  source: { thrown: unknown } | { result: SDKResultMessage },
): RunFailure => {
  const failure =
    'result' in source ? classifyResult(source.result) : classifyThrown(source.thrown);
  return { kind: failure.kind, detail: bounded(failure.detail, maxFor(failure.kind)) };
};
