import { query } from '@anthropic-ai/claude-agent-sdk';
import type { Query, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { SecretTestResult } from '../../../shared/validation/Secret';
import { confinedSpawn } from '../claude/confine';
import { cliEnv, cliSettings } from '../claude/settings';
import { dropScratch, makeScratch } from '../projects/workspace';
import { NO_REDACTION } from './redact';
import type { Redactor } from './redact';

/*
 * The Test of a Claude account's token: one tiny real turn on it, through the same sandboxed spawn
 * an agent's turn uses (claude/confine.ts, the token on a descriptor), on the cheapest model with a
 * one-word prompt, no tools and one model call, in a scratch folder of its own that is removed when
 * it ends. What the stream shows is read by modelTestResult:
 *  - refused: Anthropic turned the credential down (an authentication or OAuth failure, an account
 *    on hold or needing verification, a billing failure, or an HTTP 401 or 403);
 *  - accepted: the turn succeeded, or the account was only rate limited, which Anthropic can tell
 *    only once it has accepted the credential;
 *  - unreachable: anything else (an overloaded or failing API, no network, the CLI not starting, no
 *    answer within TIMEOUT_MS), since none of those says whether the token is good.
 * Nothing about the turn is logged or stored but the result, and the CLI's stderr when it exits
 * with an error (confine.ts), scrubbed with the user's redactor; it spends a few tokens of the
 * account. The scratch folder and the timer are released however the turn ends, a CLI that fails
 * to start included.
 */

export const MODEL_TEST_MODEL = 'haiku';
const TIMEOUT_MS = 60_000;
const PROMPT = 'Reply with one word: ok';

const REFUSED_ERRORS = new Set([
  'authentication_failed',
  'oauth_org_not_allowed',
  'account_on_hold',
  'verification_required',
  'billing_error',
]);
const REFUSED_STATUSES = new Set([401, 403]);

// The HTTP status of the API error a turn ended on; only a completed turn's result carries one.
const resultStatus = (m: SDKMessage): number | null =>
  m.type === 'result' && m.subtype === 'success' ? (m.api_error_status ?? null) : null;

const refusal = (m: SDKMessage): boolean => {
  if (m.type === 'assistant') return m.error !== undefined && REFUSED_ERRORS.has(m.error);
  if (m.type === 'system' && m.subtype === 'api_retry') {
    return (
      REFUSED_ERRORS.has(m.error) ||
      (m.error_status !== null && REFUSED_STATUSES.has(m.error_status))
    );
  }
  const status = resultStatus(m);
  return status !== null && REFUSED_STATUSES.has(status);
};

const acceptance = (m: SDKMessage): boolean => {
  if (m.type === 'assistant') return m.error === 'rate_limit';
  if (m.type !== 'result') return false;
  return (m.subtype === 'success' && !m.is_error) || resultStatus(m) === 429;
};

// What the messages a token's test turn streamed say about the token (see the header).
export const modelTestResult = (messages: ReadonlyArray<SDKMessage>): SecretTestResult => {
  if (messages.some(refusal)) return 'refused';
  if (messages.some(acceptance)) return 'accepted';
  return 'unreachable';
};

export type ModelCheck = (token: string, redactor?: Redactor) => Promise<SecretTestResult>;

export const modelCheck: ModelCheck = async (token, redactor = NO_REDACTION) => {
  const folder = crypto.randomUUID();
  const cwd = makeScratch(folder);
  const abortController = new AbortController();
  const timer = setTimeout(() => {
    abortController.abort();
  }, TIMEOUT_MS);
  const seen: Array<SDKMessage> = [];
  let response: Query | null = null;
  try {
    response = query({
      prompt: PROMPT,
      options: {
        model: MODEL_TEST_MODEL,
        effort: 'low',
        tools: [],
        maxTurns: 1,
        settingSources: [],
        settings: cliSettings,
        skills: [],
        env: cliEnv(),
        cwd,
        title: 'Token test',
        persistSession: false,
        abortController,
        spawnClaudeCodeProcess: confinedSpawn(cwd, { readOnly: true, token, redactor }),
      },
    });
    for await (const m of response) {
      seen.push(m);
      if (m.type === 'result') break;
    }
  } catch (error) {
    // a stream that broke still says what it saw before; nothing of the turn is logged but its kind
    console.warn(
      `Testing a Claude token: the test turn ended early (${error instanceof Error ? error.name : 'unknown'})`,
    );
  } finally {
    clearTimeout(timer);
    response?.close();
    dropScratch(folder);
  }
  return modelTestResult(seen);
};
