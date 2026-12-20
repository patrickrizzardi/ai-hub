import { expect, test } from 'bun:test';

import type { Row } from './rows';
import { sameRow } from './rows';
import type { ToolCall } from './tools';
import type { Part } from './transcript';

const call = (over: Partial<ToolCall> = {}): ToolCall => ({
  id: 'c1',
  name: 'Read',
  label: 'Read a.ts',
  startedAt: 1,
  result: null,
  over: false,
  ...over,
});

const part = (part: Part): Row => ({
  kind: 'part',
  key: part.key,
  lead: 'part',
  ownerTurn: true,
  part,
});

// Bug: the chat re-renders every mounted row on each streamed word because the assembly rebuilds every
// part (same content, new object) and the skip test compares objects; or the opposite, a row that did change
// (a call's result arriving, the answer finishing, one more word) is judged the same and shows stale.
// Tier: Medium (the chat's re-render contract; a wrong "same" ships a stale screen).
test.each([
  {
    name: 'a rebuilt part with the same content',
    a: part({ kind: 'interim', key: 'm1', text: 'Reading' }),
    b: part({ kind: 'interim', key: 'm1', text: 'Reading' }),
    same: true,
  },
  {
    name: 'a rebuilt call with the same result',
    a: part({
      kind: 'tool',
      key: 'm2',
      call: call({ result: { ok: true, output: 'x', durationMs: 5 } }),
    }),
    b: part({
      kind: 'tool',
      key: 'm2',
      call: call({ result: { ok: true, output: 'x', durationMs: 5 } }),
    }),
    same: true,
  },
  {
    name: 'one more word of narration',
    a: part({ kind: 'interim', key: 'm1', text: 'Reading' }),
    b: part({ kind: 'interim', key: 'm1', text: 'Reading the' }),
    same: false,
  },
  {
    name: 'a call that has now answered',
    a: part({ kind: 'tool', key: 'm2', call: call() }),
    b: part({
      kind: 'tool',
      key: 'm2',
      call: call({ result: { ok: true, output: '', durationMs: 5 } }),
    }),
    same: false,
  },
  {
    name: 'an answer that has its turn’s figures now',
    a: part({ kind: 'final', key: 'm3', text: 'Done' }),
    b: part({ kind: 'final', key: 'm3', text: 'Done', stats: { durationMs: 5_000, tokens: 30 } }),
    same: false,
  },
])('sameRow: $name', ({ a, b, same }) => {
  expect(sameRow(a, b)).toBe(same);
});
