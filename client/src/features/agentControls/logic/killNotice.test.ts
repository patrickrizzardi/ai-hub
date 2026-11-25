import { expect, test } from 'bun:test';

import { killedText } from './killNotice';

test('killedText counts the agents and the unread messages dropped', () => {
  expect(killedText(6, 14)).toBe('Killed 6 agents · 14 unread messages dropped.');
  expect(killedText(1, 1)).toBe('Killed 1 agent · 1 unread message dropped.');
  expect(killedText(2, 0)).toBe('Killed 2 agents.');
});
