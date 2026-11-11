import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import * as v from 'valibot';
import { cliSettings, withToken } from '../claude/settings';
import { PickFailure } from './picker';
import type { IndexedRule, PickAnswer, PickUsage, RulePicker } from './picker';

/*
 * The relevance picker on Haiku, through the Claude Agent SDK: one call per message, no tools, one
 * turn. The rule index is the system prompt and the message is the prompt, so the index, which is
 * the same for every message to the same agent, is the cached prefix: ruleIndex leaves out
 * anything that changes between calls (no timestamps, rules in id order). Measured: about 345
 * tokens after the index are written on every call, and the index is read from the cache (651
 * tokens for 7 long rules, 4,520 for 60, about 1,560 for the spike's 28); a small library whose
 * whole call stays near 700 tokens (7 short rules) was written every call and never read, which
 * fits a minimum cacheable length, and costs about $0.00015 a call either way. A library whose
 * index passes the minimum cacheable length starts reading the cache with no change to this code.
 *
 * What the model answers is untrusted: parsePick keeps only ids from the closed list it was given,
 * each once, at most MAX_PICKS, and anything that is not that JSON is a failure, never a guess.
 *
 * Each call spawns a CLI process (about 0.7 s of the 1.4 to 2.5 s a call took in the spike; see
 * .claude/plans/parked.md). Its folder is an empty directory of its own, made once per process and
 * removed when the process ends, so nothing in a project or the hub's tree is in its context.
 */

// How long a message waits for a pick before it goes out with none. The spike's calls took 1.4 to
// 2.5 s; at a 2.5 s cap, 46% of 758 live calls timed out, so the cap is 4 s.
export const PICKER_TIMEOUT_MS = 4_000;

// The most rules one message can bring, however many the model names.
export const MAX_PICKS = 5;

// The model the picker runs on, an exact id rather than the `haiku` alias, which moves to a new
// model on its own (it did, under the spike). Run `bun run eval:relevance` before changing it, and
// after any SDK or CLI bump, and compare the table with the last run; the eval costs about 30 haiku
// calls on the owner's subscription, so it is run on those changes only.
export const PICKER_MODEL = 'claude-haiku-5-5';

// Tuned on the spike's prompts (14 of 14 login prompts and 39 of 39 required rules); the "most
// messages need 0 to 2" and "5 is a ceiling" lines are what cut over-picking. Run
// `bun run eval:relevance` before changing these instructions or the index format (ruleIndex), and
// after any SDK or CLI bump, and compare the table with the last run; it costs about 30 haiku calls
// on the owner's subscription, so it is run on those changes only.
export const PICKER_INSTRUCTIONS =
  "You pick which of the rules below apply to the user's message, which arrives inside <message> " +
  'tags. Most messages need 0 to 2 rules. Skip meta and process rules unless the message is ' +
  'about that. 5 is a ceiling, not a target. Answer with JSON only, {"rules":[ids]}, with an ' +
  'empty list when none apply.';

// Given, the CLI spends no second call of its own on naming the session.
const TITLE = 'Relevance pick';

// One line per rule, in id order, so the same rules always make the same bytes.
export const ruleIndex = (rules: Array<IndexedRule>): string =>
  [...rules]
    .sort((a, b) => a.id - b.id)
    .map(
      ({ id, name, description }) =>
        `[${id}] ${name.replaceAll(/\s+/g, ' ')}: ${description.replaceAll(/\s+/g, ' ')}`,
    )
    .join('\n');

export const pickerSystemPrompt = (rules: Array<IndexedRule>): string =>
  `${PICKER_INSTRUCTIONS}\n\nRules:\n${ruleIndex(rules)}`;

const AnswerSchema = v.object({ rules: v.array(v.unknown()) });

// The JSON object in an answer: the whole text, or the span from its first { to its last } when
// the model wrapped it in a code fence or a sentence.
const jsonIn = (answer: string): unknown => {
  const text = answer.trim();
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start === -1 || end <= start) return undefined;
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch {
      return undefined;
    }
  }
};

// The ids an answer picks among `known`, in the order given, each once, at most MAX_PICKS; null
// when the answer is not {"rules": [...]}.
export const parsePick = (answer: string, known: Array<number>): Array<number> | null => {
  const parsed = v.safeParse(AnswerSchema, jsonIn(answer));
  if (!parsed.success) return null;
  const allowed = new Set(known);
  const picked: Array<number> = [];
  for (const id of parsed.output.rules) {
    if (typeof id === 'number' && allowed.has(id) && !picked.includes(id)) picked.push(id);
  }
  return picked.slice(0, MAX_PICKS);
};

let folder: string | null = null;

const removeFolder = (path: string): void => {
  if (folder === path) folder = null;
  try {
    rmSync(path, { recursive: true, force: true });
  } catch (error) {
    console.error(`Removing the picker folder ${path} failed`, error);
  }
};

/*
 * The picker's working directory, made on first use and removed when the process ends. Created
 * synchronously and its removal registered in the same step, so there is no moment in which the
 * directory exists and nothing is set to remove it, and a failed creation leaves nothing behind
 * and is retried by the next pick.
 *
 * Removal runs on 'exit' and on SIGINT and SIGTERM. 'exit' alone is not enough for the hub: on a
 * signal the web server's handler waits out its graceful-shutdown time (15 minutes by default)
 * before it exits, and a container stop kills the process long before, so 'exit' never runs. A
 * signal handler replaces the signal's default of ending the process, so when nothing else listens
 * for the signal (a script, a test), the handler hands the signal back once the folder is gone. A
 * pick that starts after the folder was removed makes a new one. A kill -9 leaves the directory,
 * which sits in the container's /tmp.
 */
export const pickerFolder = (): string => {
  if (folder === null) {
    const path = mkdtempSync(join(tmpdir(), 'hub-picker-'));
    process.once('exit', () => {
      removeFolder(path);
    });
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.once(signal, () => {
        removeFolder(path);
        if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
      });
    }
    folder = path;
  }
  return folder;
};

// What the result reports: tokens summed over every model the call used (one, in practice), and
// the SDK's cost estimate.
const usageOf = (result: SDKResultMessage): { model: string | null; usage: PickUsage | null } => {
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

const pick = async (
  message: string,
  rules: Array<IndexedRule>,
  signal: AbortSignal,
  token: () => Promise<string>,
): Promise<PickAnswer> => {
  // the session's Claude token; this process runs no tool, so it travels in the CLI's environment
  const env = withToken(await token());
  const abortController = new AbortController();
  const stop = (): void => {
    abortController.abort();
  };
  if (signal.aborted) stop();
  signal.addEventListener('abort', stop, { once: true });
  const response = query({
    prompt: `<message>\n${message}\n</message>`,
    options: {
      model: PICKER_MODEL,
      systemPrompt: pickerSystemPrompt(rules),
      tools: [],
      maxTurns: 1,
      effort: 'low',
      settingSources: [],
      settings: cliSettings,
      skills: [],
      env,
      cwd: pickerFolder(),
      title: TITLE,
      persistSession: false,
      abortController,
    },
  });
  try {
    for await (const m of response) {
      if (m.type !== 'result') continue;
      const { model, usage } = usageOf(m);
      if (m.subtype !== 'success') {
        throw new PickFailure(`The pick ended ${m.subtype}`, model, usage);
      }
      const ruleIds = parsePick(
        m.result,
        rules.map((rule) => rule.id),
      );
      if (ruleIds === null) throw new PickFailure('The pick was not {"rules":[...]}', model, usage);
      return { ruleIds, model, usage };
    }
    throw new PickFailure('The pick ended without a result', null, null);
  } finally {
    signal.removeEventListener('abort', stop);
    response.close();
  }
};

export const haikuPicker: RulePicker = {
  model: PICKER_MODEL,
  timeoutMs: PICKER_TIMEOUT_MS,
  pick,
};
