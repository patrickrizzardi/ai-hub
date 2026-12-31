import { expect, test } from 'bun:test';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { TOOL_TYPING_MAX } from '../../../shared/validation/ToolEvent';
import type { ToolResult, ToolTyping, ToolUse } from '../../../shared/validation/ToolEvent';
import { createRedactor, NO_REDACTION } from '../secrets/redact';
import type { Redactor } from '../secrets/redact';
import { createToolTracker } from './toolEvents';

/*
 * What the tracker sends while the model writes a call's input (toolTyping). Tier: Medium (the
 * stream-to-socket contract of a running call) for the rate and replacement rules and what is left
 * out (all but the end of the text, and subagents), each a bug that would reach the socket on every
 * token; High (secrets reaching a client) for a preview typed through a secret value.
 */

const stream = (event: Record<string, unknown>, parent: string | null = null): SDKMessage =>
  ({
    type: 'stream_event',
    event,
    parent_tool_use_id: parent,
    uuid: 'u',
    session_id: 's',
  }) as unknown as SDKMessage;

const begin = (index = 0, parent: string | null = null): SDKMessage =>
  stream(
    {
      type: 'content_block_start',
      index,
      content_block: { type: 'tool_use', id: 'toolu_1', name: 'Write', input: {} },
    },
    parent,
  );
const piece = (partial: string, index = 0, parent: string | null = null): SDKMessage =>
  stream(
    {
      type: 'content_block_delta',
      index,
      delta: { type: 'input_json_delta', partial_json: partial },
    },
    parent,
  );

const track = (
  redactor: Redactor = NO_REDACTION,
): {
  now: { ms: number };
  events: Array<ToolUse | ToolResult | ToolTyping>;
  note: (message: SDKMessage) => void;
} => {
  const now = { ms: 1_000_000 };
  const events: Array<ToolUse | ToolResult | ToolTyping> = [];
  const { note } = createToolTracker(
    (event) => events.push(event),
    redactor,
    () => now.ms,
  );
  return { now, events, note };
};
const typed = (events: Array<ToolUse | ToolResult | ToolTyping>): Array<string> =>
  events.flatMap((event) => (event.type === 'toolTyping' ? [event.text] : []));

test('Medium: previews go out at once, then at most four a second, each the latest text (bug: a preview goes out on every token (a socket frame per few characters), or the first text waits a full interval, or an unchanged text is sent again, or a later one is not the latest)', () => {
  const { now, events, note } = track();
  note(begin());
  note(piece('{"file_path":"/a.ts","content":"he'));
  expect(typed(events)).toEqual(['he']);
  now.ms += 100;
  note(piece('llo'));
  expect(typed(events)).toEqual(['he']);
  now.ms += 200;
  note(piece(' world'));
  expect(typed(events)).toEqual(['he', 'hello world']);
  now.ms += 300;
  note(piece('","x":1'));
  expect(typed(events)).toEqual(['he', 'hello world']);
});

test("Medium: a preview is the end of the text, and a subagent sends none (bug: the whole file reaches the socket on every preview (megabytes for a long write), or a subagent's call, which is not this conversation's, shows on the main row)", () => {
  const { events, note } = track();
  note(begin());
  note(piece(`{"content":"${'x'.repeat(TOOL_TYPING_MAX + 50)}`));
  expect(typed(events).map((text) => text.length)).toEqual([TOOL_TYPING_MAX]);
  const quiet = track();
  quiet.note(begin(0, 'toolu_parent'));
  quiet.note(piece('{"content":"hello', 0, 'toolu_parent'));
  expect(quiet.events).toEqual([]);
});

test('Medium: a preview typed through a secret value never shows any of it (bug: a preview cut from the typed text before it is scrubbed, or sent while a value is half typed (no stream holds a preview back: each one is the whole text so far), so the part of a secret typed by then reaches the socket; or the held start never shown once it turns out to be no value)', () => {
  const token = 'ghp_previewtoken0123';
  const { now, events, note } = track(createRedactor([{ label: 'GitHub token', value: token }]));
  note(begin());
  for (const part of ['{"content":"push ghp_pre', 'viewtoken', '0123 now', ' and ghp_', 'x"']) {
    note(piece(part));
    now.ms += 300;
  }
  expect(typed(events)).toEqual([
    'push ',
    'push [secret: GitHub token] now',
    'push [secret: GitHub token] now and ',
    'push [secret: GitHub token] now and ghp_x',
  ]);
  for (const text of typed(events)) expect(text).not.toContain('ghp_pre');
});
