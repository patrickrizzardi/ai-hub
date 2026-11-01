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
interface ContextReading {
  input: number;
  cacheRead: number;
  cacheCreation: number;
  output: number;
}

const contextUsed = (r: ContextReading): number =>
  r.input + r.cacheRead + r.cacheCreation + r.output;

export const contextEvent = (used: number, max: number): SessionEventBody => ({
  type: 'context',
  used,
  max,
  percent: Math.round((used / max) * 1000) / 10,
});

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
      const u = e.usage;
      reading = {
        input: u.input_tokens ?? reading.input,
        cacheRead: u.cache_read_input_tokens ?? reading.cacheRead,
        cacheCreation: u.cache_creation_input_tokens ?? reading.cacheCreation,
        output: u.output_tokens,
      };
      // live: the context after every API call, not only at the end of the turn
      emit(contextEvent(contextUsed(reading), max));
    }
  };
  return { handle, used: () => (reading === null ? null : contextUsed(reading)) };
};
