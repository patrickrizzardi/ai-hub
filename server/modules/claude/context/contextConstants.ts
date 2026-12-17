import type { HubToolName } from '../../../../shared/validation/Claude';
import type { ClaudeModel } from '../usage';
import { wrapPart } from '../platformPrompt';
import { measureHubToolTokens, measureTokens } from '../tokenMeter';
import { hubToolsToMeasure } from '../tools';
import { measuringPaused, noteMeasureFailure, noteMeasureSuccess } from './measureCooldown';
import type { HubToolLimits } from '../tools/settings';

/*
 * The token costs the context breakdown (contextBreakdown.ts) adds to the stored counts. Two kinds.
 *
 * Measured, once per process: the text the hub writes (its blocks, the introductions, the cost of
 * one break between parts, the cost of the project folder's path) is measured with the token meter
 * the first time a breakdown needs it and kept, keyed by the text, so an edited text is measured
 * again and an unchanged one never. A measurement that fails is not kept: the breakdown reports
 * what depends on it as pending, and a request tries again once the user's retry window has passed
 * (measureCooldown.ts), never on every request.
 *
 * Fixed, the numbers below: what the CLI puts in every request itself. The meter cannot see these
 * (it reports 8 tokens for a system line that costs 28, and nothing for the environment block or
 * the placeholder tool), so they were measured against the usage the API reported for real turns
 * of SDK 0.3.311 (Claude Code 2.1.311), the version the lockfile pins, and read gap 0 again on
 * 0.3.312 (2.1.312). They are worth measuring again whenever that version changes or a model alias
 * moves to a new model: the first
 * numbers drifted by 8 tokens with the CLI unchanged, when haiku, sonnet and opus began resolving
 * to their 5.5 models (board card #920).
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

// What a real request carries for the hub's tools (tools/) beyond the row the CLI's context view
// reports for them: 204 tokens, the same with one, two and four hub tools beside Read (real turns
// on haiku spent 210, 440 and 1,829 where the row said 6, 236 and 1,625), so it is counted once
// for an agent with any hub tool. Measured on SDK 0.3.312 with claude-haiku-5-5 only; what the
// 204 are is not known, and an agent with hub tools and none of the SDK's was not measured.
export const HUB_TOOLS_REQUEST_TOKENS = 204;

// What the CLI puts around a message sent into a running run (a nudge, or any message the CLI takes
// at a tool boundary), beyond the message's own text: 81 tokens, the same for the run nudge (84 of
// text, 165 added) and the context nudge (96 of text, 177 added) in real runs on claude-haiku-5-5,
// SDK 0.3.312, read from the step-to-step growth of the prompt against steps with the same tool
// result and no message.
export const MID_RUN_MESSAGE_TOKENS = 81;

// What the CLI puts around a hook's text when it adds it to the conversation (the hook's name
// and a message of its own), for a glob rule. A relevance rule is not sent through a hook: the hub
// appends it to the user's message (relevanceRules.ts), and that block is measured instead.
export const HOOK_INJECTION_TOKENS = 16;

// A project folder is PROJECTS_ROOT/<uuid> (projects/workspace.ts). An agent with no project yet
// is counted for this one, a uuid whose path costs 33 tokens under /workspaces, the average of 24
// random ones (they ran from 29 to 38).
export const SAMPLE_WORKSPACE_ID = 'ff6a0425-bcb7-4a9c-899f-017b0f279b68';

const cache = new Map<string, Promise<number>>();
const settledCounts = new Map<string, number>();
const inFlight = new Set<Promise<void>>();

export type MeasureMode = 'wait' | 'background';

const trackInFlight = (measurement: Promise<unknown>): void => {
  const tracked: Promise<void> = measurement
    .then(
      () => undefined,
      () => undefined,
    )
    .then(() => {
      inFlight.delete(tracked);
    });
  inFlight.add(tracked);
};

export const measurementsInFlight = (): boolean => inFlight.size > 0;

export const measurementsSettled = async (): Promise<void> => {
  while (inFlight.size > 0) await Promise.all([...inFlight]);
};

// Measures the texts not measured yet, all in one call on the user's token, and keeps each count.
// A count is the same whoever asks, so one user's measurement serves every later breakdown. While
// the user's last attempt failed within the retry window nothing is started (measureCooldown.ts).
const measureNew = (texts: Array<string>, userId: number): void => {
  const unseen = [...new Set(texts)].filter((text) => !cache.has(text));
  if (unseen.length === 0 || measuringPaused(userId)) return;
  const batch = measureTokens(unseen, userId);
  batch.then(
    () => noteMeasureSuccess(userId),
    (error: unknown) => {
      noteMeasureFailure(userId);
      console.error('Measuring a context breakdown constant failed', error);
    },
  );
  unseen.forEach((text, i) => {
    const count = batch.then((counts) => {
      const n = counts[i];
      if (n === undefined) throw new Error('The token meter returned too few counts');
      return n;
    });
    cache.set(text, count);
    trackInFlight(count.then((n) => settledCounts.set(text, n)));
    // not kept, so a later breakdown measures it again
    count.catch(() => cache.delete(text));
  });
};

// One break between two texts costs what "a", a break and "a" cost beyond the two "a"s. A line
// break and a blank line both come to one token, so every join is counted at this price.
const ONE = 'a';
const JOINED = `${ONE}\n\n${ONE}`;

const hubToolCache = new Map<string, Promise<number>>();

const hubToolSettled = new Map<string, number>();

// Only a measurement started here says anything about the user's token: a kept count answers
// without a CLI, so it must not end a pause another measurement's failure started.
const startHubToolMeasurement = async (
  key: string,
  definitions: ReturnType<typeof hubToolsToMeasure>['tools'],
  userId: number,
): Promise<number | null> => {
  const running = measureHubToolTokens(definitions, userId);
  hubToolCache.set(key, running);
  const outcome = running.then(
    (tokens) => {
      hubToolSettled.set(key, tokens);
      noteMeasureSuccess(userId);
      return tokens;
    },
    (error: unknown) => {
      noteMeasureFailure(userId);
      if (hubToolCache.get(key) === running) hubToolCache.delete(key);
      console.error('Measuring the hub tools failed', error);
      return null;
    },
  );
  trackInFlight(outcome);
  return outcome;
};

/*
 * What these granted hub tools cost as the CLI is sent them (schemas and descriptions),
 * under these limits (the wait tool's description names the wait's length),
 * measured once per process for each set and wording, like the texts above; null when the
 * measurement failed or is paused after a failure (measureCooldown.ts). 0 for none.
 */
export const measureHubTools = async (
  granted: Array<HubToolName>,
  limits: HubToolLimits,
  userId: number,
  mode: MeasureMode = 'wait',
): Promise<number | null> => {
  const definitions = hubToolsToMeasure(granted, limits).tools;
  if (definitions.length === 0) return 0;
  const key = JSON.stringify(definitions.map(({ name, description }) => [name, description]));
  const settled = hubToolSettled.get(key);
  if (settled !== undefined) return settled;
  const kept = hubToolCache.get(key);
  if (kept === undefined) {
    if (measuringPaused(userId)) return null;
    const started = startHubToolMeasurement(key, definitions, userId);
    return mode === 'wait' ? started : null;
  }
  if (mode === 'background') return null;
  try {
    return await kept;
  } catch {
    return null;
  }
};

// The text a tag's wrapper is measured on: the wrapper around one token. What the wrapper costs
// is this text's count less that one token (MeasuredTexts.wrapper), the tags and both line breaks
// together, so how the tokenizer joins a tag to its line break is measured, not assumed.
export const wrapperProbe = (tag: string): string => wrapPart(tag, ONE);

export interface MeasuredTexts {
  // the count of a text asked for, as the model reads it inside a system prompt
  of: (text: string) => number | null;
  // what wrapping a body in this tag adds (wrapPart): the open and close tags and the two line
  // breaks; null when unmeasured, or when the tag's wrapperProbe was not among the texts asked for
  wrapper: (tag: string) => number | null;
  // the cost of one join; null when it could not be measured
  breakTokens: number | null;
}

// Counts for the texts asked for, plus the join price, measured on the user's token (tokenMeter.ts)
// when not kept already. A count that could not be measured is null.
export const measureFixed = async (
  texts: Array<string>,
  userId: number,
  mode: MeasureMode = 'wait',
): Promise<MeasuredTexts> => {
  const all = [...texts, ONE, JOINED];
  measureNew(all, userId);
  const counts = new Map<string, number | null>();
  await Promise.all(
    all.map(async (text) => {
      if (mode === 'background') {
        counts.set(text, settledCounts.get(text) ?? null);
        return;
      }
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
    wrapper: (tag) => {
      const probe = counts.get(wrapperProbe(tag)) ?? null;
      return probe === null || one === null ? null : probe - one;
    },
    breakTokens: one === null || joined === null ? null : joined - 2 * one,
  };
};
