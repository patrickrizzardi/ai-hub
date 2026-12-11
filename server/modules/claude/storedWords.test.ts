import { expect, test } from 'bun:test';
import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import { carriesWords } from './storedWords';

const entryOf = (fields: Record<string, unknown>): SessionStoreEntry =>
  ({ uuid: 'entry', timestamp: '2026-01-01T00:00:00.000Z', ...fields }) as SessionStoreEntry;

const cases: Array<[string, SessionStoreEntry, boolean]> = [
  ['an owner message as a string', entryOf({ type: 'user', message: { content: 'hello' } }), true],
  ['a blank owner string', entryOf({ type: 'user', message: { content: '  ' } }), false],
  [
    'an assistant string, which the transcript never holds',
    entryOf({ type: 'assistant', message: { content: 'hello' } }),
    false,
  ],
  [
    'assistant text',
    entryOf({ type: 'assistant', message: { content: [{ type: 'text', text: 'said' }] } }),
    true,
  ],
  [
    'assistant thinking',
    entryOf({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'mused' }] } }),
    true,
  ],
  [
    'blank text beside a tool call',
    entryOf({
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: '' },
          { type: 'tool_use', name: 'Bash' },
        ],
      },
    }),
    false,
  ],
  [
    'a tool result only',
    entryOf({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'output' }] },
    }),
    false,
  ],
  [
    'a queued prompt',
    entryOf({
      type: 'attachment',
      attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'later' },
    }),
    true,
  ],
  [
    'a queued shell command',
    entryOf({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'bash' } }),
    false,
  ],
  ['an entry with no message', entryOf({ type: 'user' }), false],
  ['a summary entry', entryOf({ type: 'summary', message: { content: 'text' } }), false],
];

// Medium tier (what wakes an observer). Bug caught: a tool call or tool result, a blank text or an
// entry type that is not talk waking every observer of a watched session, so each tool call costs
// an observer run, or a message, text or thinking not waking it, so the observer never looks.
test.each(cases)('%s', (_name, entry, expected) => {
  expect(carriesWords(entry)).toBe(expected);
});
