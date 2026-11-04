import { expect, test } from 'bun:test';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { modelTestResult } from './modelCheck';

/*
 * What a Claude token's test turn says about the token (modelCheck.ts modelTestResult), with no
 * CLI: High tier (a parser of the CLI's stream, whose answer the owner acts on by keeping or
 * replacing a token).
 * The shapes are the SDK's own message types; a live refusal was not captured, so these follow
 * the types. Bug caught, per row: a working token shown as refused or unreachable, a revoked one
 * shown as working, or an outage blamed on the token.
 */

const result = (fields: Record<string, unknown>): SDKMessage =>
  ({ type: 'result', subtype: 'success', is_error: false, result: 'ok', ...fields }) as SDKMessage;
const assistantError = (error: string): SDKMessage =>
  ({ type: 'assistant', error, message: {} }) as unknown as SDKMessage;
const retry = (status: number | null, error: string): SDKMessage =>
  ({ type: 'system', subtype: 'api_retry', error_status: status, error }) as unknown as SDKMessage;

test.each([
  ['a turn that answered', [result({})], 'accepted'],
  [
    'a rate-limited account, which Anthropic only knows once the token is in',
    [assistantError('rate_limit'), result({ is_error: true, api_error_status: 429 })],
    'accepted',
  ],
  [
    'an authentication failure',
    [assistantError('authentication_failed'), result({ is_error: true })],
    'refused',
  ],
  ['an HTTP 401 on the result', [result({ is_error: true, api_error_status: 401 })], 'refused'],
  ['a retry on 403 before the stream broke', [retry(403, 'unknown')], 'refused'],
  [
    'an overloaded API',
    [retry(529, 'overloaded'), result({ is_error: true, api_error_status: 529 })],
    'unreachable',
  ],
  ['no network', [retry(null, 'unknown')], 'unreachable'],
  ['a CLI that never answered', [], 'unreachable'],
] as const)('%s', (_case, messages, expected) => {
  expect(modelTestResult(messages)).toBe(expected);
});
