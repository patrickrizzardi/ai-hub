import { expect, test } from 'bun:test';

import type { ReactionView } from '@shared/validation/Reaction';

import { withReactionNotes } from './reactionBubbles';
import type { Entry } from './transcript';

const targetId = '11111111-1111-4111-8111-111111111111';
const addedId = '55555555-5555-4555-8555-555555555555';
const removedId = '66666666-6666-4666-8666-666666666666';

const userEntry = (id: string, text: string): Entry => ({
  kind: 'user',
  key: id,
  id,
  text,
  images: [],
  files: [],
  who: 'You',
  whoTip: '',
  undelivered: false,
  midTurn: false,
});

const answer: Entry = {
  kind: 'agent',
  key: 'turn-1',
  parts: [{ kind: 'final', key: 'a', id: targetId, text: '## Release plan\nShip on Friday.' }],
};

const reaction: ReactionView = {
  id: '22222222-2222-4222-8222-222222222222',
  sessionId: '33333333-3333-4333-8333-333333333333',
  targetKind: 'message',
  targetId,
  emoji: '👍',
  quote: 'Release plan Ship on Friday.',
  state: 'delivered',
  failure: null,
  messageId: addedId,
  removalMessageId: removedId,
  createdAt: '2026-12-21T10:00:00.000Z',
  deliveredAt: '2026-12-21T10:00:05.000Z',
  removedAt: '2026-12-21T10:01:00.000Z',
};

test('the messages that handed a reaction and its removal to the agent become notes', () => {
  const entries = [
    answer,
    userEntry(addedId, 'The owner reacted 👍 to your message: ‘Release plan’'),
    userEntry(removedId, 'The owner removed their 👍 reaction from your message: ‘Release plan’'),
    userEntry('77777777-7777-4777-8777-777777777777', 'Thanks'),
  ];
  const [, added, removed, typed] = withReactionNotes(entries, [reaction]);
  expect(added).toMatchObject({
    text: '👍 on ‘Release plan’',
    reaction: { reactionId: reaction.id, removal: false },
  });
  expect(removed).toMatchObject({
    text: 'Removed 👍 from ‘Release plan’',
    reaction: { removal: true },
  });
  expect(typed).toEqual(entries[3]);
});

test('with no reactions the entries are left as they are', () => {
  const entries = [userEntry(addedId, 'Hello')];
  expect(withReactionNotes(entries, [])).toEqual(entries);
});
