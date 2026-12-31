import { describe, expect, test } from 'bun:test';
import type { SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import {
  classifyRunError,
  DETAIL_MAX_LENGTH,
  TurnError,
  UNKNOWN_FAILURE,
} from '../modules/claude/runError';
import type { RunFailure } from '../modules/claude/runError';

/*
 * The failure classifier (modules/claude/runError.ts), which turns the errors a run throws and the
 * error results the agent returns into the kind and the one-line detail stored on the run and shown
 * to the owner and to the dispatching agent.
 *
 * It turns untrusted error shapes into stored, shown data. Every case below carries the SECRET
 * text in the place its error shape holds free text, and the test fails any detail that repeats it
 * or runs past DETAIL_MAX_LENGTH. Many cases (a table of rows and one more test), past the usual
 * eight, because each is a separate shape a different producer emits (a hub error, the SDK's three
 * error classes, an HTTP status, the result subtypes and terminal reasons); none combines.
 */

const CONVERSATION_MISSING_DETAIL =
  "the agent runtime no longer has this session's saved conversation, so it cannot resume it";

const SECRET = '/app/server/secret.ts: relation "users" does not exist; SELECT password FROM users';

// An SDKResultMessage with the fields the classifier reads; the rest of the message is not read.
const resultOf = (fields: Record<string, unknown>): SDKResultMessage =>
  ({
    type: 'result',
    is_error: true,
    uuid: crypto.randomUUID(),
    ...fields,
  }) as unknown as SDKResultMessage;

const errorResult = (
  subtype: string,
  fields: Record<string, unknown> = {},
): { result: SDKResultMessage } => ({
  result: resultOf({ subtype, errors: [SECRET], ...fields }),
});

const apiErrorResult = (status: number | null, fields: Record<string, unknown> = {}) => ({
  result: resultOf({ subtype: 'success', result: SECRET, api_error_status: status, ...fields }),
});

const sdkError = (fields: Record<string, unknown>): Error =>
  Object.assign(new Error(`exited. stderr: ${SECRET}`), fields);

describe('classifyRunError', () => {
  test.each([
    [
      'an error the hub does not know names only its constructor',
      { thrown: new Error(SECRET) },
      { kind: 'unknown', detail: 'the run failed on an unexpected error (Error)' },
    ],
    [
      'an SDK error result the hub does not know names its class and code, never its text',
      { thrown: sdkError({ errorClass: 'error_result', code: 'ECONNREFUSED' }) },
      {
        kind: 'unknown',
        detail: 'the run failed on an unexpected error (Error, error_result, ECONNREFUSED)',
      },
    ],
    [
      'an error whose name and class are really text names nothing',
      {
        thrown: Object.assign(new Error('x'), { name: SECRET, errorClass: SECRET, code: SECRET }),
      },
      UNKNOWN_FAILURE,
    ],
    ['a thrown value that is not an error object', { thrown: SECRET }, UNKNOWN_FAILURE],
    [
      'the agent runtime missing the session conversation, thrown',
      {
        thrown: sdkError({
          errorClass: 'error_result',
          message: `Claude Code returned an error result: No conversation found with session ID: 7b83744a-84d8-4908-a28a-7167e91bcca0 at ${SECRET}`,
        }),
      },
      { kind: 'conversation_missing', detail: CONVERSATION_MISSING_DETAIL },
    ],
    [
      'the agent runtime missing the session conversation, as an error result',
      errorResult('error_during_execution', {
        errors: [`No conversation found with session ID: abc ${SECRET}`],
      }),
      { kind: 'conversation_missing', detail: CONVERSATION_MISSING_DETAIL },
    ],
    [
      "a hub error's own kind and message",
      { thrown: new TurnError('The query ended without a result message', { kind: 'no_result' }) },
      { kind: 'no_result', detail: 'The query ended without a result message' },
    ],
    [
      'the agent process exiting',
      { thrown: sdkError({ errorClass: 'process_exited_nonzero', exitCode: 137 }) },
      { kind: 'crash', detail: 'the agent process exited with code 137' },
    ],
    [
      'the agent process killed by a signal',
      { thrown: sdkError({ errorClass: 'process_killed_by_signal', signal: 'SIGKILL' }) },
      { kind: 'crash', detail: 'the agent process was killed by SIGKILL' },
    ],
    [
      'a signal name that is really text',
      { thrown: sdkError({ errorClass: 'process_killed_by_signal', signal: SECRET }) },
      { kind: 'crash', detail: 'the agent process was killed' },
    ],
    [
      'a thrown error carrying an HTTP status',
      { thrown: sdkError({ status: 529 }) },
      { kind: 'overloaded', detail: 'API overloaded (529)' },
    ],
    [
      'a result that ended on an API overload',
      apiErrorResult(529),
      { kind: 'overloaded', detail: 'API overloaded (529)' },
    ],
    [
      'a result that ended on a rate limit',
      apiErrorResult(429),
      { kind: 'rate_limit', detail: 'rate limited by the API (429)' },
    ],
    [
      'a result the API refused as unauthenticated',
      apiErrorResult(401),
      { kind: 'auth', detail: 'the API refused the credentials (401)' },
    ],
    [
      'a result whose prompt no longer fits, whatever the status',
      apiErrorResult(400, { terminal_reason: 'prompt_too_long' }),
      {
        kind: 'context_overflow',
        detail: "the conversation is too long for the model's context window (400)",
      },
    ],
    [
      'a result that hit the turn limit',
      errorResult('error_max_turns', { terminal_reason: 'max_turns' }),
      { kind: 'max_turns', detail: 'stopped after hitting the max turns limit' },
    ],
    [
      'an execution error naming the API overload only in its text',
      errorResult('error_during_execution', {
        errors: [`API Error: {"error":{"type":"overloaded_error"}} at ${SECRET}`],
      }),
      { kind: 'overloaded', detail: 'API overloaded' },
    ],
    [
      'an error result that carries no error list',
      errorResult('error_during_execution', { errors: undefined }),
      { kind: 'unknown', detail: 'the run ended with an error (error_during_execution)' },
    ],
    [
      'an unexplained error result whose reason is text',
      errorResult('error_during_execution', { terminal_reason: SECRET }),
      { kind: 'unknown', detail: 'the run ended with an error (error_during_execution)' },
    ],
  ] as Array<[string, Parameters<typeof classifyRunError>[0], RunFailure]>)(
    "High: %s (bug: every failure reading 'The run failed' again (a shape no longer mapped to its kind), or a database error's SQL, a file path or the agent's stderr reaching the stored detail)",
    (_case, source, expected) => {
      const failure = classifyRunError(source);
      expect(failure).toEqual(expected);
      expect(failure.detail).not.toContain('secret');
      expect(failure.detail).not.toContain('users');
      expect(Array.from(failure.detail).length).toBeLessThanOrEqual(DETAIL_MAX_LENGTH);
    },
  );

  // A hub error's message is shown as written, so a long one is the one detail that is cut.
  test('High: a long hub message is cut to the detail limit', () => {
    const failure = classifyRunError({
      thrown: new TurnError('é'.repeat(DETAIL_MAX_LENGTH * 3), { kind: 'unknown' }),
    });
    expect(Array.from(failure.detail)).toHaveLength(DETAIL_MAX_LENGTH);
    expect(failure.detail.endsWith('…')).toBe(true);
  });
});
