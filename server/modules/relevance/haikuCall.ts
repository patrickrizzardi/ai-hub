import type { SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import { cliSettings, withToken } from '../claude/settings';
import { resultOnCli } from './warmPool';
import type { PickUsage } from './picker';

/*
 * The one-shot Haiku call the hub makes on a user's behalf outside an agent's own turn, shared by
 * the relevance picker (haikuPicker.ts) and the session namer (sessions/sessionTitleModel.ts): no
 * tools, one turn, no saved session, no settings or skills from disk. The caller owns what is
 * specific to it: the model id, the prompts, the CLI's folder, and what the answer means. `title`
 * is fixed by the caller so the CLI makes no second call of its own to name the session.
 */

export interface HaikuCall {
  // the session's Claude token; this process runs no tool, so it travels in the CLI's environment
  token: string;
  model: string;
  systemPrompt: string;
  prompt: string;
  // an empty directory of the caller's, so nothing in a project is in the CLI's context
  cwd: string;
  title: string;
  signal: AbortSignal;
  // false keeps the warm pool out of it (warmPool.ts CliRequest.warm); absent: warm
  warm?: boolean;
}

export interface HaikuResult {
  message: SDKResultMessage;
  // the model that answered and what it used, as the SDK reports them; null when it reported none
  model: string | null;
  usage: PickUsage | null;
}

// What the result reports: tokens summed over every model the call used (one, in practice), and
// the SDK's cost estimate.
const usageOf = (result: SDKResultMessage): Pick<HaikuResult, 'model' | 'usage'> => {
  const models = Object.entries(result.modelUsage);
  if (models.length === 0) return { model: null, usage: null };
  const sum = (pick: (u: (typeof models)[number][1]) => number): number =>
    models.reduce((total, [, u]) => total + pick(u), 0);
  return {
    model: models[0]?.[0] ?? null,
    usage: {
      inputTokens: sum((u) => u.inputTokens),
      cacheWriteTokens: sum((u) => u.cacheCreationInputTokens),
      cacheReadTokens: sum((u) => u.cacheReadInputTokens),
      outputTokens: sum((u) => u.outputTokens),
      estimatedUsd: Number.isFinite(result.total_cost_usd) ? result.total_cost_usd : null,
    },
  };
};

/*
 * Runs the call on a warm or cold CLI (warmPool.ts) and answers its result message with the usage;
 * null when the stream ended with no result (also after an abort). A CLI failure is thrown.
 * O(1) time and memory apart from the CLI process.
 */
export const callHaiku = async (call: HaikuCall): Promise<HaikuResult | null> => {
  const { token, model, systemPrompt, prompt, cwd, title, signal, warm = true } = call;
  const message = await resultOnCli({
    token,
    systemPrompt,
    prompt,
    signal,
    warm,
    options: {
      model,
      tools: [],
      maxTurns: 1,
      effort: 'low',
      settingSources: [],
      settings: cliSettings,
      skills: [],
      env: withToken(token),
      cwd,
      title,
      persistSession: false,
    },
  });
  return message === null ? null : { message, ...usageOf(message) };
};
