import { describe, expect, test } from 'bun:test';
import type { SDKPartialAssistantMessage } from '@anthropic-ai/claude-agent-sdk';
import { contextEvent, createContextTracker } from './contextTracker';

type StreamEvent = SDKPartialAssistantMessage['event'];

const WINDOW = 1_000_000;

// Only the fields the tracker reads exist on the wire shape it is given.
const asEvent = (event: Record<string, unknown>): StreamEvent => event as unknown as StreamEvent;

const messageStart = (input: number, cacheRead: number): StreamEvent =>
  asEvent({
    type: 'message_start',
    message: {
      usage: {
        input_tokens: input,
        cache_read_input_tokens: cacheRead,
        cache_creation_input_tokens: 0,
        output_tokens: 1,
      },
    },
  });

const messageDelta = (usage: Record<string, unknown>): StreamEvent =>
  asEvent({ type: 'message_delta', usage });

const sampling = (input: number, cacheRead: number, output: number) => ({
  type: 'message',
  input_tokens: input,
  cache_read_input_tokens: cacheRead,
  cache_creation_input_tokens: 0,
  output_tokens: output,
});

// Bug caught: "Largest context" over 100% in the Inbox. A request with a server-side tool loop
// (web search) reports its top-level usage as the sum over its iterations, so the stored context
// ran past the model's window. Tier: High (data integrity of sessions.contextTokens).
describe('context tracker', () => {
  test('a multi-call turn stores the last call alone, never the sum of the calls', () => {
    const emitted: Array<unknown> = [];
    const tracker = createContextTracker((event) => emitted.push(event), WINDOW);
    const calls = [
      { input: 5, cacheRead: 100_000, output: 400 },
      { input: 5, cacheRead: 100_400, output: 300 },
      { input: 5, cacheRead: 100_700, output: 200 },
    ];
    for (const call of calls) {
      tracker.handle(messageStart(call.input, call.cacheRead));
      tracker.handle(
        messageDelta({
          input_tokens: call.input,
          cache_read_input_tokens: call.cacheRead,
          cache_creation_input_tokens: null,
          output_tokens: call.output,
        }),
      );
    }
    expect(tracker.used()).toBe(5 + 100_700 + 200);
    expect(emitted.at(-1)).toEqual(contextEvent(100_905, WINDOW));
  });

  test('a call with a server-side tool loop counts its last sampling iteration, not the iteration sums', () => {
    const tracker = createContextTracker(() => undefined, WINDOW);
    tracker.handle(messageStart(5, 90_000));
    // three iterations, each resending its prompt: the top level is their sum, 270k+
    tracker.handle(
      messageDelta({
        input_tokens: 15,
        cache_read_input_tokens: 270_900,
        cache_creation_input_tokens: 0,
        output_tokens: 900,
        iterations: [sampling(5, 90_000, 100), sampling(5, 90_100, 300), sampling(5, 90_800, 500)],
      }),
    );
    expect(tracker.used()).toBe(5 + 90_800 + 500);
  });

  test('a compaction iteration after the last sampling one is not read as the context', () => {
    const tracker = createContextTracker(() => undefined, WINDOW);
    tracker.handle(messageStart(5, 90_000));
    tracker.handle(
      messageDelta({
        input_tokens: 5,
        cache_read_input_tokens: 90_000,
        cache_creation_input_tokens: 0,
        output_tokens: 100,
        iterations: [sampling(5, 90_000, 100), { ...sampling(7, 0, 3), type: 'compaction' }],
      }),
    );
    expect(tracker.used()).toBe(5 + 90_000 + 100);
  });
});
