import { describe, expect, test } from 'bun:test';

import type { BudgetRow } from '../api/types';
import { aNote, anAgent } from '../testFixtures';
import type { ImpactDraft } from './budget';
import {
  carsOf,
  defaultProject,
  impactOf,
  isOver,
  overRows,
  parseBudget,
  projectChoices,
  stripScale,
} from './budget';

const row = (overrides: Partial<BudgetRow> = {}): BudgetRow => ({
  agentId: 1,
  projectId: 5,
  budgetTokens: 100,
  budgetSource: 'hub',
  usedTokens: 90,
  unmeasuredNotes: 0,
  alwaysOnNotes: 3,
  ...overrides,
});

// High tier (a validator at a boundary). Catches: a budget of 0 or 200,001, or text such as "1e3",
// "12.5" or "-4", reaching the hub; a thousands comma the owner typed being refused.
describe('parseBudget', () => {
  test.each([
    ['1', 1],
    ['200000', 200_000],
    ['2,000', 2000],
    [' 400 ', 400],
  ])('accepts %p as %p', (text, tokens) => {
    expect(parseBudget(text)).toEqual({ tokens });
  });

  test.each(['', '0', '200001', '-4', '12.5', '1e3', 'abc', '1 000'])('refuses %p', (text) => {
    expect(parseBudget(text)).toEqual({ error: 'Must be a whole number from 1 to 200,000' });
  });
});

// High tier (the rule behind the banner and the "N over" count). Catches: an Off budget (0) read as
// "everyone is over"; use exactly at the budget read as over; the banner naming a small overage
// before the biggest one.
describe('who is over', () => {
  test('Off is never over, and the budget itself is not over', () => {
    expect(isOver(row({ budgetTokens: 0, usedTokens: 5000 }))).toBe(false);
    expect(isOver(row({ usedTokens: 100 }))).toBe(false);
    expect(isOver(row({ usedTokens: 101 }))).toBe(true);
  });

  test('the biggest overage comes first, across projects', () => {
    const rows = [
      row({ agentId: 1, projectId: 5, usedTokens: 110 }),
      row({ agentId: 2, projectId: 6, usedTokens: 300 }),
      row({ agentId: 3, projectId: null, usedTokens: 100 }),
    ];
    expect(overRows(rows).map((over) => [over.agentId, over.projectId])).toEqual([
      [2, 6],
      [1, 5],
    ]);
  });
});

// Medium tier (picks what the owner first sees). Catches: opening on a project with no one over
// while another has two; "No project" ordered before the projects.
test('the tab opens on the project with most agents over, and No project comes last', () => {
  const rows = [
    row({ agentId: 1, projectId: null, usedTokens: 500 }),
    row({ agentId: 1, projectId: 6, usedTokens: 120 }),
    row({ agentId: 2, projectId: 6, usedTokens: 130 }),
    row({ agentId: 1, projectId: 5, usedTokens: 10 }),
  ];
  const choices = projectChoices(rows);
  expect(choices.map((choice) => choice.projectId)).toEqual([5, 6, null]);
  expect(defaultProject(choices)).toBe(6);
});

describe('the strip', () => {
  const frontend = anAgent({ id: 1, name: 'Frontend', roleIds: [10] });
  const notes = [
    aNote({ id: 1, share: 'none', headerTokens: 40, projectIds: [5], confirmedDaysAgo: 10 }),
    aNote({ id: 2, share: 'all', agentId: 2, headerTokens: 50, confirmedDaysAgo: 3 }),
    aNote({
      id: 3,
      share: 'role',
      agentId: 2,
      roleIds: [10],
      headerTokens: 30,
      confirmedDaysAgo: 8,
    }),
    aNote({ id: 4, share: 'all', agentId: 2, headerTokens: 20, confirmedDaysAgo: 60 }),
    // not drawn: another role's, another project's, relevance, archived
    aNote({ id: 5, share: 'role', agentId: 2, roleIds: [99], headerTokens: 9 }),
    aNote({ id: 6, share: 'all', agentId: 2, headerTokens: 9, projectIds: [6] }),
    aNote({ id: 7, trigger: 'RELEVANCE', headerTokens: 9 }),
    aNote({ id: 8, headerTokens: 9, archivedAt: '2026-11-01T00:00:00.000Z' }),
  ];

  // Medium tier. Catches: a car for a note the agent does not load, or a missing one; the order
  // not being every agent, role, own with the oldest confirmation first; amber on the wrong car.
  test('draws one car per loaded note, in order, amber from where the total passes the budget', () => {
    const cars = carsOf(notes, frontend, 5, 100);
    expect(cars.map((car) => [car.note.id, car.kind, car.past])).toEqual([
      [4, 'all', false], // 20, the oldest of the every-agent notes
      [2, 'all', false], // 70
      [3, 'role', false], // 100 is the budget, not past it
      [1, 'own', true],
    ]);
  });

  // Medium tier. Catches: an unmeasured note drawn as 0 and so hidden, or counted toward "past".
  test('keeps a note that is not yet measured, as a car with no tokens that adds nothing', () => {
    const cars = carsOf(
      [aNote({ id: 1, headerTokens: null }), aNote({ id: 2, headerTokens: 60 })],
      frontend,
      5,
      50,
    );
    expect(cars.map((car) => [car.note.id, car.tokens, car.past])).toEqual([
      [1, null, false],
      [2, 60, true],
    ]);
  });

  // Low tier, scale only. Catches: the budget line falling off the strip when use is lower, and a
  // zero scale (an Off budget with no use) that divides by 0.
  test('the scale holds the larger of the budget and the use, and is never 0', () => {
    expect(stripScale(500, 300)).toBeCloseTo(540);
    expect(stripScale(100, 300)).toBeCloseTo(324);
    expect(stripScale(0, 0)).toBeGreaterThan(0);
  });
});

describe('the impact of a note on the budgets', () => {
  const frontend = anAgent({ id: 1, name: 'Frontend', roleIds: [10] });
  const backend = anAgent({ id: 2, name: 'Backend' });
  const agents = [frontend, backend];
  const rows = [
    row({ agentId: 1, projectId: 5, usedTokens: 90 }),
    row({ agentId: 2, projectId: 5, usedTokens: 10 }),
  ];
  const draft: ImpactDraft = {
    agentId: 1,
    title: 'x'.repeat(40),
    readWhenLine: `Read when ${'y'.repeat(20)}`,
    share: 'all',
    roleIds: [],
    projectIds: [5],
    trigger: 'ALWAYS',
  };

  // Medium tier. Catches: a shared note counted for its owner only; an agent pushed over left
  // unnamed; one already over named as "pushed" again.
  test('a new shared always-on note adds to every agent it reaches and names who it pushes over', () => {
    const impact = impactOf(draft, null, rows, agents);
    expect(impact?.headerTokens).toBe(18);
    expect(impact?.agentCount).toBe(2);
    expect(impact?.lines.map((line) => [line.agentId, line.before, line.after])).toEqual([
      [1, 90, 108],
      [2, 10, 28],
    ]);
    expect(impact?.pushedOver.map((line) => line.agentId)).toEqual([1]);
  });

  // Medium tier. Catches: a note moved to Relevance still counted; a note not yet measured taking
  // tokens off that the hub never added; a global note counted in one project only.
  test('moving a note to Relevance takes its header off, and an unmeasured or archived one takes off nothing', () => {
    const current = aNote({ id: 9, agentId: 1, share: 'all', projectIds: [], headerTokens: 30 });
    const asRelevance = { ...draft, projectIds: [], trigger: 'RELEVANCE' as const };
    // both agents carry the 30-token note in their use
    const carrying = rows.map((one) => ({
      ...one,
      usedTokens: one.usedTokens + (one.agentId === 2 ? 30 : 0),
    }));
    const moved = impactOf(asRelevance, current, carrying, agents);
    expect(moved?.lines.map((line) => [line.agentId, line.before, line.after])).toEqual([
      [1, 90, 60],
      [2, 40, 10],
    ]);
    expect(impactOf(asRelevance, { ...current, headerTokens: null }, rows, agents)?.lines).toEqual(
      [],
    );
    expect(
      impactOf(asRelevance, { ...current, archivedAt: '2026-11-01T00:00:00.000Z' }, rows, agents)
        ?.lines,
    ).toEqual([]);
  });

  test('there is nothing to say until an agent is picked', () => {
    expect(impactOf({ ...draft, agentId: null }, null, rows, agents)).toBeNull();
  });
});
