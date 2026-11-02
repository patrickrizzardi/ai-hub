import { act, renderHook } from '@testing-library/react';
import { expect, test } from 'bun:test';

import { useCardDrafts } from './useCardDrafts';

// Bug: a rejection note written for one ask is offered again when the agent asks the same card a
// new question, so the card opens in rejecting mode with an old note under a new request. Tier:
// Medium (a draft the owner sends to an agent, kept across card switches).
test('a rejection note belongs to the ask it was written for, not to the card', () => {
  const { result } = renderHook(() => useCardDrafts());
  act(() => result.current.setRejection(7, '2026-11-02T10:00:00.000Z', 'Take the other one'));

  expect(result.current.rejection(7, '2026-11-02T10:00:00.000Z')).toBe('Take the other one');
  // asked again later: the card is a new request, with no note
  expect(result.current.rejection(7, '2026-11-02T11:00:00.000Z')).toBeNull();

  act(() => result.current.setRejection(7, '2026-11-02T10:00:00.000Z', null));
  expect(result.current.rejection(7, '2026-11-02T10:00:00.000Z')).toBeNull();
});
