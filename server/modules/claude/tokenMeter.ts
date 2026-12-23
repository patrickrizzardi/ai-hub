import { tmpdir } from 'node:os';
import { startup } from '@anthropic-ai/claude-agent-sdk';
import type { McpSdkServerConfigWithInstance, Options } from '@anthropic-ai/claude-agent-sdk';
import { defaultAccountToken } from '../sessions/account';
import { withMeasurementSlot } from './measurementSlots';
import { defaultSettings, withToken } from './settings';
import { hubServer } from './tools';
import type { HubToolDefinition } from './tools';
import { createTurnInput } from './turnInput';

/*
 * Exact token counts of what a session is sent. A throwaway session is started with the piece
 * under test and asked for its context usage, which the CLI answers through the token-count
 * endpoint with no model call, so a measurement costs a process boot and no tokens.
 *
 * Text is measured as the system prompt. The CLI puts its own prefix in front of any non-empty
 * custom prompt, and the row it reports counts that too. A session whose whole prompt is PROBE, a
 * single token, measures the prefix (row minus the probe's one token), and it is subtracted. An
 * empty prompt gets no prefix and no row, so empty text is 0 without a session.
 *
 * A tool list is measured as the tool schemas of a session with no prompt. The hub's own tools
 * (tools/) are measured the same way, served as in a real run, from the row the CLI reports for MCP
 * tools.
 *
 * At most MAX_CONCURRENT_MEASUREMENT_CLIS of these CLIs run at once (measurementSlots.ts), however
 * many texts, tool sets or callers ask: a cold start asks for hundreds and each boot costs a process.
 *
 * Counts were identical across haiku, sonnet, opus and fable, so one model measures for all.
 *
 * The count endpoint needs a Claude token. A measurement is made on behalf of the user whose text
 * it is, on the token of that user's default account (sessions/account.ts), read from the secrets
 * store once per call; a user with no usable account, or whose token is refused or will not
 * open, gets a rejection of that one call, and the count stays unmeasured until a later try
 * (library/tokenCounts.ts measureMissing logs it and moves on). Every session a call starts is
 * awaited together, so however many of them fail, the call rejects once and no failure is left
 * unhandled (an unhandled one takes the hub down, and the boot pass measures every agent). The CLI
 * runs no tool and no turn, so the token travels in its environment (settings.ts withToken).
 */

// One token on every Claude tokenizer; the prefix is measured against this
const PROBE = 'a';

type ContextRow = 'system_prompt' | 'system_tools' | 'mcp_tools';

const rowTokensInSlot = async (
  session: Pick<Options, 'systemPrompt' | 'tools' | 'mcpServers'>,
  rowId: ContextRow,
  token: string,
): Promise<number> => {
  const input = createTurnInput();
  const warmup = await startup({
    options: {
      ...defaultSettings,
      env: withToken(token),
      skills: [],
      model: 'haiku',
      cwd: tmpdir(),
      persistSession: false,
      ...session,
    },
  });
  const query = warmup.query(input.iterable);
  try {
    const usage = await query.getContextUsage();
    const row = usage.categories.find((c) => c.id === rowId);
    // The CLI swallows a failed token-count call (a refused token, an unreachable API) and reports
    // only the buffer and free-space rows, so a missing row means the count did not happen.
    if (row === undefined) {
      throw new Error(
        `Context usage reported no ${rowId} row: the CLI's token-count call failed, ` +
          'so the token was refused or the API could not be reached',
      );
    }
    return row.tokens;
  } finally {
    input.close();
    query.close();
  }
};

const rowTokens = async (
  session: Pick<Options, 'systemPrompt' | 'tools' | 'mcpServers'>,
  rowId: ContextRow,
  token: string,
): Promise<number> => withMeasurementSlot(async () => rowTokensInSlot(session, rowId, token));

const promptTokens = async (systemPrompt: string, token: string): Promise<number> =>
  rowTokens({ systemPrompt, tools: [] }, 'system_prompt', token);

// What the CLI adds in front of any non-empty custom system prompt.
const sdkPrefix = async (token: string): Promise<number> => (await promptTokens(PROBE, token)) - 1;

// Counts for several texts at once, in order, sharing one prefix measurement, on the user's token.
export const measureTokens = async (
  texts: Array<string>,
  userId: number,
): Promise<Array<number>> => {
  const token = await defaultAccountToken(userId);
  // the prefix in the same Promise.all as the texts: awaited apart, it would be left unhandled when
  // a text's measurement rejects first
  const [overhead, ...counts] = await Promise.all([
    sdkPrefix(token),
    ...texts.map(async (text) => (text === '' ? 0 : promptTokens(text, token))),
  ]);
  return counts.map((count, i) => (texts[i] === '' ? 0 : count - overhead));
};

// The tool schemas the session is sent for this list of the SDK's tools; no tools, no schemas.
export const measureToolTokens = async (tools: Array<string>, userId: number): Promise<number> => {
  if (tools.length === 0) return 0;
  return rowTokens({ systemPrompt: '', tools }, 'system_tools', await defaultAccountToken(userId));
};

export const measureRemoteMcpTokens = async (
  server: McpSdkServerConfigWithInstance,
  userId: number,
): Promise<number> =>
  rowTokens(
    { systemPrompt: '', tools: [], mcpServers: { [server.name]: server } },
    'mcp_tools',
    await defaultAccountToken(userId),
  );

// The schemas, descriptions included, of these hub tools as a run's CLI is sent them.
export const measureHubToolTokens = async (
  tools: Array<HubToolDefinition>,
  userId: number,
): Promise<number> => {
  if (tools.length === 0) return 0;
  // the timeout is never reached: measuring calls no tool
  const server = hubServer({ tools, timeoutMs: 60_000 });
  return rowTokens(
    { systemPrompt: '', tools: [], mcpServers: server },
    'mcp_tools',
    await defaultAccountToken(userId),
  );
};
