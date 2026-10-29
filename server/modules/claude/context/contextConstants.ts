import type { ClaudeModel } from '../usage';
import { measureTokens } from '../tokenMeter';

/*
 * The token costs the context breakdown (contextBreakdown.ts) adds to the stored counts. Two kinds.
 *
 * Measured, once per process: the text the hub writes (its blocks, the introductions, the cost of
 * one break between parts, the cost of the project folder's path) is measured with the token meter
 * the first time a breakdown needs it and kept, keyed by the text, so an edited text is measured
 * again and an unchanged one never. A measurement that fails is not kept: the breakdown reports
 * what depends on it as pending and the next request tries again.
 *
 * Fixed, the numbers below: what the CLI puts in every request itself. The meter cannot see these
 * (it reports 8 tokens for a system line that costs 28, and nothing for the environment block or
 * the placeholder tool), so they were measured against the usage the API reported for real turns
 * of SDK 0.3.311 (Claude Code 2.1.311), the version the lockfile pins, and read gap 0 again on
 * 0.3.312 (2.1.312). They are worth measuring again whenever that version changes or a model alias
 * moves to a new model: the first
 * numbers drifted by 8 tokens with the CLI unchanged, when haiku, sonnet and opus began resolving
 * to their 5.5 models (.claude/plans/parked.md, "What the CLI adds to a request, and tool counts
 * that overstate it").
 */

// The CLI's own system line, its own block in front of everything the hub sends: 27 tokens of text
// and 1 for the system section itself.
export const CLI_SYSTEM_LINE_TOKENS = 28;

// What the API reports for a real turn beyond the request the CLI sends through a proxy. Counting
// that proxied request (system, tools, messages) comes to 23 tokens less than the usage of the same
// agent's real turn, in every case measured: 7 agents, 3 models, with and without tools, in two
// project folders. The CLI's request differs when its endpoint is not Anthropic's, so what the 23
// are is not known; it does not grow with the prompt, the tools or the model.
export const CLI_REQUEST_EXTRA_TOKENS = 23;

// The CLI adds a placeholder tool (for deferred tool loading) whenever an agent has any tools, on
// top of what the meter measures for them. An agent with no tools gets no tools at all.
export const TOOL_PLACEHOLDER_TOKENS = 83;

// The environment block the CLI attaches to the first message, without the project folder's path:
// the platform lines, the safety note, the model's name and the date. The model's name is in it,
// so it differs a little by model. Measured again on 2026-10-29 for what the aliases then resolved
// to (claude-haiku-5-5, claude-sonnet-5-5, claude-opus-5-5 and fable): every one came out 8 tokens
// above the first measurement (290, 292, 288, 288), with and without tools and at every effort. The
// first message's attachments are the platform lines, the model's identity, a token-budget
// reminder and the date; which of them grew was not isolated, so the 8 are counted here, with the
// attachments, rather than in a line of their own.
export const ENVIRONMENT_BLOCK_TOKENS: Record<ClaudeModel, number> = {
  haiku: 298,
  sonnet: 300,
  opus: 296,
  fable: 296,
};

// What the CLI puts around a hook's text when it adds it to the conversation (the hook's name
// and a message of its own), for a glob rule. A relevance rule is not sent through a hook: the hub
// appends it to the user's message (relevanceRules.ts), and that block is measured instead.
export const HOOK_INJECTION_TOKENS = 16;

// A project folder is PROJECTS_ROOT/<uuid> (projects/workspace.ts). An agent with no project yet
// is counted for this one, a uuid whose path costs 33 tokens under /workspaces, the average of 24
// random ones (they ran from 29 to 38).
export const SAMPLE_WORKSPACE_ID = 'ff6a0425-bcb7-4a9c-899f-017b0f279b68';

const cache = new Map<string, Promise<number>>();

// Measures the texts not measured yet, all in one call, and keeps each count.
const measureNew = (texts: Array<string>): void => {
  const unseen = [...new Set(texts)].filter((text) => !cache.has(text));
  if (unseen.length === 0) return;
  const batch = measureTokens(unseen);
  unseen.forEach((text, i) => {
    const count = batch.then((counts) => {
      const n = counts[i];
      if (n === undefined) throw new Error('The token meter returned too few counts');
      return n;
    });
    cache.set(text, count);
    count.catch((error: unknown) => {
      // not kept, so the next breakdown measures it again
      cache.delete(text);
      console.error('Measuring a context breakdown constant failed', error);
    });
  });
};

// One break between two texts costs what "a", a break and "a" cost beyond the two "a"s. A line
// break and a blank line both come to one token, so every join is counted at this price.
const ONE = 'a';
const JOINED = `${ONE}\n\n${ONE}`;

export interface MeasuredTexts {
  // the count of a text asked for, as the model reads it inside a system prompt
  of: (text: string) => number | null;
  // the cost of one join; null when it could not be measured
  breakTokens: number | null;
}

// Counts for the texts asked for, plus the join price. A count that could not be measured is null.
export const measureFixed = async (texts: Array<string>): Promise<MeasuredTexts> => {
  const all = [...texts, ONE, JOINED];
  measureNew(all);
  const counts = new Map<string, number | null>();
  await Promise.all(
    all.map(async (text) => {
      try {
        counts.set(text, (await cache.get(text)) ?? null);
      } catch {
        counts.set(text, null);
      }
    }),
  );
  const one = counts.get(ONE) ?? null;
  const joined = counts.get(JOINED) ?? null;
  return {
    of: (text) => counts.get(text) ?? null,
    breakTokens: one === null || joined === null ? null : joined - 2 * one,
  };
};
