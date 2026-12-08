import { expect, test } from 'bun:test';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { NO_REDACTION } from '../secrets/redact';
import { createToolTracker } from './toolEvents';

/*
 * What the tool tracker hands the live work observer (liveWork/ingest.ts). Medium tier: presence
 * and the check after a write are made from these two calls, so a call that is missed, doubled or
 * taken from a subagent shows the owner the wrong agent at work.
 */

const assistant = (parent: string | null): SDKMessage =>
  ({
    type: 'assistant',
    parent_tool_use_id: parent,
    uuid: 'u',
    session_id: 's',
    message: {
      content: [
        { type: 'text', text: 'working' },
        { type: 'tool_use', id: 'toolu_1', name: 'Edit', input: { file_path: '/w/a.ts' } },
      ],
    },
  }) as unknown as SDKMessage;

const result = (parent: string | null): SDKMessage =>
  ({
    type: 'user',
    parent_tool_use_id: parent,
    uuid: 'u',
    session_id: 's',
    message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }] },
  }) as unknown as SDKMessage;

const observed = (): { seen: Array<string>; observer: Parameters<typeof createToolTracker>[3] } => {
  const seen: Array<string> = [];
  return {
    seen,
    observer: {
      call: (name, id, input) => {
        seen.push(`call ${name} ${id} ${JSON.stringify(input)}`);
      },
      result: (id) => {
        seen.push(`result ${id}`);
      },
    },
  };
};

// Catches: the observer given the call after the tool ran (it must see the input before the write
// lands), given a result it never saw the call of, or given a subagent's calls (a subagent's file
// work is not the session's presence).
test('the observer sees a main-loop call with its input, then its result, and no subagent', () => {
  const { seen, observer } = observed();
  const { note } = createToolTracker(() => undefined, NO_REDACTION, Date.now, observer);

  note(assistant(null));
  note(result(null));
  note(assistant('toolu_parent'));
  note(result('toolu_parent'));

  expect(seen).toEqual(['call Edit toolu_1 {"file_path":"/w/a.ts"}', 'result toolu_1']);
});

test('a tracker with no observer works as before', () => {
  const events: Array<string> = [];
  const { note } = createToolTracker((event) => {
    events.push(event.type);
  }, NO_REDACTION);

  note(assistant(null));
  note(result(null));

  expect(events).toEqual(['toolUse', 'toolResult']);
});
