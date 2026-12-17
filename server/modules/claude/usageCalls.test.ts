import { test } from 'bun:test';
import fc from 'fast-check';
import { assertProperty } from '../../../shared/utils/assertProperty';
import { assignCalls, priceCalls } from './usageCalls';
import type { Call, Turn } from './usageCalls';
import type { ClaudeModel, Counts } from './usage';

/*
 * Usage cost math behind scripts/recompute-usage.ts (usageCalls.ts): the price of a session's API
 * calls and which turn's row each call belongs to. High tier (money: a recomputed usage row is the
 * cost the owner reads and budgets from).
 */

const PRICED_MODELS: ReadonlyArray<{ modelId: string; family: ClaudeModel }> = [
  { modelId: 'claude-sonnet-5-5', family: 'sonnet' },
  { modelId: 'claude-opus-5-5', family: 'opus' },
];

const TOKEN_LIMIT = 2_000_000;
const TIME_LIMIT_MS = 10_000;

const call = fc
  .record({
    model: fc.constantFrom(...PRICED_MODELS),
    start: fc.nat(TIME_LIMIT_MS),
    length: fc.nat(2000),
    inputTokens: fc.nat(TOKEN_LIMIT),
    outputTokens: fc.nat(TOKEN_LIMIT),
    thinkingTokens: fc.nat(TOKEN_LIMIT),
    cacheReadTokens: fc.nat(TOKEN_LIMIT),
    cacheWriteTokens: fc.nat(TOKEN_LIMIT),
    webSearchRequests: fc.nat(20),
  })
  .map(({ model, length, ...fields }): Omit<Call, 'messageId' | 'subpath'> => ({
    ...fields,
    modelId: model.modelId,
    family: model.family,
    end: fields.start + length,
    cacheWrite5m: 0,
  }));

const calls = fc
  .array(call, { maxLength: 12 })
  .map((made): Array<Call> =>
    made.map((fields, index) => ({ ...fields, messageId: `m${index}`, subpath: '' })),
  );

const turn = fc.record<Turn>({
  model: fc.constantFrom<ClaudeModel>('sonnet', 'opus'),
  storedAt: fc.nat(TIME_LIMIT_MS + 2000),
  durationMs: fc.nat(TIME_LIMIT_MS),
});

const pricedCounts = (priced: ReturnType<typeof priceCalls>): Counts => {
  if ('unpriced' in priced) throw new Error(priced.unpriced);
  return priced.counts;
};

const TOKEN_COUNTERS = [
  'inputTokens',
  'outputTokens',
  'cacheReadTokens',
  'cacheCreationTokens',
  'thinkingTokens',
  'webSearchRequests',
] as const;

const conservedAcross = (whole: Counts, parts: ReadonlyArray<Counts>): boolean =>
  TOKEN_COUNTERS.every(
    (counter) => whole[counter] === parts.reduce((sum, part) => sum + part[counter], 0),
  ) &&
  Math.abs(whole.costMicros - parts.reduce((sum, part) => sum + part.costMicros, 0)) <=
    parts.length;

// Bug caught: a recomputed row whose cost or tokens differ from the calls it was made of, so the
// owner's spend is over- or under-stated by a recompute. Costs may differ only by the micro each
// priced part rounds.
test('High: the price of calls split into two groups differing from the price of all of them', () => {
  assertProperty(
    fc.property(calls, fc.array(fc.boolean(), { maxLength: 12 }), (all, mask) => {
      const first = all.filter((_call, index) => mask[index] === true);
      const second = all.filter((_call, index) => mask[index] !== true);
      return conservedAcross(pricedCounts(priceCalls(all)), [
        pricedCounts(priceCalls(first)),
        pricedCounts(priceCalls(second)),
      ]);
    }),
  );
});

// Bug caught: a call credited to two rows (spend counted twice), or to none and not listed (spend
// lost), so the rows plus the contested and unclaimed calls no longer add up to the session's spend.
test('High: a call credited to two turns’ rows, or lost, so a session’s rows, contested and unclaimed calls do not add up to its calls', () => {
  assertProperty(
    fc.property(calls, fc.array(turn, { maxLength: 4 }), (all, turns) => {
      const { windows, contested, unclaimed } = assignCalls(all, turns);
      const credited = windows.flat().filter((made) => !contested.has(made));
      const heldOnce = new Set(credited).size === credited.length;
      const everyCallOnce = all.every(
        (made) =>
          [credited.includes(made), contested.has(made), unclaimed.includes(made)].filter(Boolean)
            .length === 1,
      );
      const parts = [credited, [...contested], unclaimed].map((group) =>
        pricedCounts(priceCalls(group)),
      );
      return heldOnce && everyCallOnce && conservedAcross(pricedCounts(priceCalls(all)), parts);
    }),
  );
});
