import type { SDKPartialAssistantMessage } from '@anthropic-ai/claude-agent-sdk';
import type { SessionEventBody } from '../../../shared/validation/SessionEvent';
import type { ClaudeModel } from './usage';

/*
 * The context a turn has filled: the model's window, the fill after each main-loop API call, and
 * the `context` event the client draws its meter from. startTurn (execute.ts) creates a tracker per
 * turn and feeds it the raw stream events; the turn's end emits the final fill with contextEvent.
 */

type Emit = (event: SessionEventBody) => void;

// Every model has a 1M-token window except haiku, which has 200k. Fixed here rather than read from
// the SDK, whose reported window can be a smaller compaction window.
export const contextWindow = (family: ClaudeModel): number =>
  family === 'haiku' ? 200_000 : 1_000_000;

// Token counts of one API call; the context after that call is everything sent plus its answer.
export interface ContextReading {
  input: number;
  cacheRead: number;
  cacheCreation: number;
  output: number;
}

export const contextUsed = (r: ContextReading): number =>
  r.input + r.cacheRead + r.cacheCreation + r.output;

export const contextEvent = (used: number, max: number): SessionEventBody => ({
  type: 'context',
  used,
  max,
  percent: Math.round((used / max) * 1000) / 10,
});

// One entry of a request's `usage.iterations`.
interface UsageIteration {
  type: string;
  input_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  output_tokens: number;
}

/*
 * The usage the API reports for a request, as a message_delta event carries it and as the CLI
 * stores it on a transcript entry (it merges the delta's usage into the message's own). A null or
 * missing count is unchanged since the request's start, which `readingFromUsage` takes as `before`.
 */
export interface RequestUsage {
  input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  output_tokens?: number | null;
  iterations?: ReadonlyArray<UsageIteration> | null;
}

/*
 * A request with a server-side tool loop (web search, web fetch) samples the model once per
 * iteration, and the top-level usage counts of its message_delta add up every iteration: each one
 * resends the whole prompt, so the sums run far past the window. The context the request ended on
 * is its last model-sampling iteration (compaction and advisor entries are other requests), which
 * the API documents as the way to read the window size. Null when the usage carries no such entry,
 * and the top-level counts are then the one call's own. O(iterations) time, O(1) memory.
 */
const lastSamplingIteration = (iterations: RequestUsage['iterations']): UsageIteration | null =>
  iterations?.findLast((iteration) => iteration.type === 'message') ?? null;

/*
 * The one rule for the context a request ended on, shared by the live tracker and the backfill of
 * the rows written before this rule (contextBackfill.ts): the last sampling iteration when the usage
 * has one, otherwise the top-level counts, each falling back to `before` where the usage leaves it
 * null. O(iterations) time, O(1) memory.
 */
export const readingFromUsage = (usage: RequestUsage, before: ContextReading): ContextReading => {
  const lastSampling = lastSamplingIteration(usage.iterations);
  return lastSampling === null
    ? {
        input: usage.input_tokens ?? before.input,
        cacheRead: usage.cache_read_input_tokens ?? before.cacheRead,
        cacheCreation: usage.cache_creation_input_tokens ?? before.cacheCreation,
        output: usage.output_tokens ?? before.output,
      }
    : {
        input: lastSampling.input_tokens,
        cacheRead: lastSampling.cache_read_input_tokens,
        cacheCreation: lastSampling.cache_creation_input_tokens,
        output: lastSampling.output_tokens,
      };
};

export interface ContextTracker {
  // takes a main-loop raw API stream event and ignores the ones that carry no token counts
  handle: (e: SDKPartialAssistantMessage['event']) => void;
  // the context after the latest API call; null before any call
  used: () => number | null;
}

// Tracks the latest main-loop API call's counts, since the context is wherever that call ended,
// and emits the context after every call.
export const createContextTracker = (emit: Emit, max: number): ContextTracker => {
  let reading: ContextReading | null = null;
  const handle: ContextTracker['handle'] = (e) => {
    if (e.type === 'message_start') {
      const u = e.message.usage;
      reading = {
        input: u.input_tokens,
        cacheRead: u.cache_read_input_tokens ?? 0,
        cacheCreation: u.cache_creation_input_tokens ?? 0,
        output: u.output_tokens,
      };
    } else if (e.type === 'message_delta' && reading !== null) {
      // message_delta carries the call's final counts; null means unchanged since message_start
      reading = readingFromUsage(e.usage, reading);
      // live: the context after every API call, not only at the end of the turn
      emit(contextEvent(contextUsed(reading), max));
    }
  };
  return { handle, used: () => (reading === null ? null : contextUsed(reading)) };
};
