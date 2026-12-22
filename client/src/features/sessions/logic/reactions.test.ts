import { expect, test } from 'bun:test';

import type { ReactionView } from '@shared/validation/Reaction';

import {
  activeByTarget,
  chipStateOf,
  chipTip,
  labelOfText,
  mergeReaction,
  noteWords,
  targetKeyOf,
} from './reactions';

const messageId = '11111111-1111-4111-8111-111111111111';

const reaction = (over: Partial<ReactionView> = {}): ReactionView => ({
  id: '22222222-2222-4222-8222-222222222222',
  sessionId: '33333333-3333-4333-8333-333333333333',
  targetKind: 'message',
  targetId: messageId,
  emoji: '👍',
  quote: 'Done',
  state: 'queued',
  failure: null,
  messageId: null,
  removalMessageId: null,
  createdAt: '2026-12-21T10:00:00.000Z',
  deliveredAt: null,
  removedAt: null,
  ...over,
});

test.each([
  {
    name: 'a late queued answer does not undo a delivered push',
    held: reaction({ state: 'delivered', deliveredAt: '2026-12-21T10:00:05.000Z' }),
    incoming: reaction(),
    kept: 'held',
  },
  {
    name: 'a late delivered push does not bring a removed reaction back',
    held: reaction({
      state: 'delivered',
      deliveredAt: '2026-12-21T10:00:05.000Z',
      removedAt: '2026-12-21T10:01:00.000Z',
    }),
    incoming: reaction({ state: 'delivered', deliveredAt: '2026-12-21T10:00:05.000Z' }),
    kept: 'held',
  },
  {
    name: 'a delivered push replaces the queued row',
    held: reaction(),
    incoming: reaction({ state: 'delivered', deliveredAt: '2026-12-21T10:00:05.000Z' }),
    kept: 'incoming',
  },
  {
    name: 'a retry that fails again on the same progress takes the newer row',
    held: reaction({ state: 'failed', failure: 'The run ended' }),
    incoming: reaction({ state: 'failed', failure: 'The agent stopped' }),
    kept: 'incoming',
  },
])('$name', ({ held, incoming, kept }) => {
  const merged = mergeReaction([held], incoming);
  expect(merged).toEqual([kept === 'held' ? held : incoming]);
});

test('a reaction the page does not hold yet is added after the others', () => {
  const first = reaction();
  const second = reaction({ id: '44444444-4444-4444-8444-444444444444', emoji: '🎉' });
  expect(mergeReaction([first], second)).toEqual([first, second]);
});

test('removed reactions are not listed under their target', () => {
  const kept = reaction();
  const removed = reaction({
    id: '44444444-4444-4444-8444-444444444444',
    removedAt: '2026-12-21T10:01:00.000Z',
  });
  expect(activeByTarget([kept, removed]).get(targetKeyOf('message', messageId))).toEqual([kept]);
});

test.each([
  { name: 'queued', row: reaction(), state: 'queued' },
  {
    name: 'delivered',
    row: reaction({ state: 'delivered', deliveredAt: '2026-12-21T10:00:05.000Z' }),
    state: 'delivered',
  },
  { name: 'failed', row: reaction({ state: 'failed', failure: 'The run ended' }), state: 'failed' },
])('a $name reaction draws as $state', ({ row, state }) => {
  expect(chipStateOf(row)).toBe(state);
});

test('a chip tells you whether removing it tells the agent', () => {
  const delivered = reaction({ state: 'delivered', deliveredAt: '2026-12-21T10:00:05.000Z' });
  const failed = reaction({ state: 'failed', failure: 'The run ended' });
  expect(chipTip(reaction(), 'planner', false)).toContain('planner is told');
  expect(chipTip(delivered, 'planner', false)).toContain('planner is told');
  expect(chipTip(failed, 'planner', false)).toContain('planner is not told');
  expect(chipTip(delivered, 'planner', true)).not.toContain('Click to remove');
});

test.each([
  { text: 'Intro line\n\n## Release plan\nBody', label: 'Release plan' },
  { text: 'Short answer', label: 'Short answer' },
  {
    text: 'one two three four five six seven eight nine ten',
    label: 'one two three four five six seven eight…',
  },
])('the label of "$text" is "$label"', ({ text, label }) => {
  expect(labelOfText(text)).toBe(label);
});

test('the note says what was reacted to, or removed', () => {
  expect(noteWords({ emoji: '👍', removal: false, label: 'Release plan' })).toBe(
    '👍 on ‘Release plan’',
  );
  expect(noteWords({ emoji: '👍', removal: true, label: 'Release plan' })).toBe(
    'Removed 👍 from ‘Release plan’',
  );
});
