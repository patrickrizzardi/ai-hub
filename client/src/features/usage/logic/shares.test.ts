import { expect, test } from 'bun:test';

import { agentColours, legendEntries, shareSegments } from './shares';

const names = ['executor', 'code-reviewer', 'security', 'ux', 'planner', 'recon', 'tessa', 'a11y'];

// High tier (figures drawn as a bar): segments that do not add up to the plan's tokens draw a bar
// that lies about where the plan's tokens went. Catches: shares not summing to the row, and a
// no-agent slice given an agent's colour.
test('segments add up to the plan, most first, with no-agent in neutral grey', () => {
  const colours = agentColours(['executor', 'ux']);
  const row = {
    tokens: 1_000,
    byAgent: [
      { name: 'executor', tokens: 600 },
      { name: 'ux', tokens: 300 },
      { name: null, tokens: 100 },
    ],
  };
  const segments = shareSegments(row, colours);
  expect(segments.reduce((sum, one) => sum + one.tokens, 0)).toBe(row.tokens);
  expect(segments.reduce((sum, one) => sum + one.share, 0)).toBeCloseTo(1, 10);
  expect(segments.map((one) => one.label)).toEqual(['executor', 'ux', 'No agent']);
  expect(segments[2]?.colour).toBe('bg-faint');
  expect(shareSegments({ tokens: 0, byAgent: [] }, colours)).toEqual([]);
});

// Low tier (colour assignment, how the page looks). Catches: two agents on screen drawn in one colour,
// so the key under the table cannot tell them apart.
test('every agent in an answer gets its own colour, however often its name repeats', () => {
  const all = agentColours(names);
  expect(new Set(all.values()).size).toBe(names.length);
  expect(agentColours([...names, ...names]).size).toBe(names.length);
});

// Low tier (the key under the table). Catches: an agent the plans spent on missing from the key, or
// the key out of the order of the bars.
test('the legend lists every agent the plans spent on, most tokens first', () => {
  const colours = agentColours(['a', 'b']);
  const entries = legendEntries(
    [
      {
        byAgent: [
          { name: 'a', tokens: 10 },
          { name: null, tokens: 5 },
        ],
      },
      { byAgent: [{ name: 'b', tokens: 20 }] },
    ],
    colours,
  );
  expect(entries.map((one) => one.label)).toEqual(['b', 'a', 'No agent']);
});
