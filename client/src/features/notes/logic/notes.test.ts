import { describe, expect, test } from 'bun:test';

import { anAgent, aNote, NOW } from '../testFixtures';
import {
  audienceOf,
  defaultSort,
  filterNotes,
  filtersFromParams,
  needsLook,
  noFilters,
  paramsOfFilters,
  sortNotes,
} from './notes';

const frontend = anAgent({ id: 1, name: 'Frontend Engineer', roleIds: [10] });
const backend = anAgent({ id: 2, name: 'Backend Engineer', roleIds: [20] });
const fixer = anAgent({ id: 3, name: 'Front End Fixer', roleIds: [10] });
const agents = [frontend, backend, fixer];
const ownerName = (id: number): string => agents.find((agent) => agent.id === id)?.name ?? '';

const titles = (notes: ReadonlyArray<{ title: string }>): Array<string> =>
  notes.map((note) => note.title);

// Bug: the "unconfirmed" flag appears one day early or late (89 vs 90), or lands on an archived
// note that no session loads, so the owner chases notes that cannot matter. Tier: High (a boundary
// the owner acts on, plan #14).
describe('needsLook', () => {
  test.each([
    ['89 days is still fine', 89, null, false],
    ['90 days needs a look', 90, null, true],
    ['an archived note is never flagged', 300, '2026-11-01T00:00:00.000Z', false],
  ])('%s', (_name, confirmedDaysAgo, archivedAt, expected) => {
    expect(needsLook(aNote({ confirmedDaysAgo, archivedAt }), NOW)).toBe(expected);
  });
});

// Bug: a filter ignores its neighbours (the project filter drops the global notes an agent
// receives, "receives" shows only the agent's own notes, archived notes leak into Active), so the
// list lies about what an agent carries. Tier: High (filtering is the page's core logic).
describe('filterNotes', () => {
  const mine = aNote({ id: 1, title: 'Mine, private', agentId: 1 });
  const viaRole = aNote({ id: 2, title: 'Role note', agentId: 2, share: 'role', roleIds: [10] });
  const everyone = aNote({ id: 3, title: 'Everyone, global', agentId: 2, share: 'all' });
  const otherRole = aNote({
    id: 4,
    title: 'Backend role',
    agentId: 2,
    share: 'role',
    roleIds: [20],
  });
  const privateOfOther = aNote({ id: 5, title: 'Backend private', agentId: 2 });
  const archived = aNote({
    id: 6,
    title: 'Archived one',
    agentId: 1,
    archivedAt: '2026-11-01T00:00:00.000Z',
  });
  const stale = aNote({ id: 7, title: 'Stale', agentId: 1, confirmedDaysAgo: 100 });
  const inProject = aNote({ id: 8, title: 'In ai-hub', agentId: 1, projectIds: [5], share: 'all' });
  const all = [mine, viaRole, everyone, otherRole, privateOfOther, archived, stale, inProject];
  const run = (filters: Partial<typeof noFilters>): Array<string> =>
    titles(filterNotes(all, { ...noFilters, ...filters }, { agents, ownerName, now: NOW }));

  test('Active hides archived notes and Archived shows only them', () => {
    expect(run({})).not.toContain('Archived one');
    expect(run({ status: 'archived' })).toEqual(['Archived one']);
  });

  test('Needs a look shows only live notes unconfirmed for 90 days', () => {
    expect(run({ status: 'look' })).toEqual(['Stale']);
  });

  test('"owns" shows an agent’s own notes; "receives" adds what reaches it through its role and every agent', () => {
    expect(run({ agentId: 1 })).toEqual(['Mine, private', 'Stale', 'In ai-hub']);
    expect(run({ agentId: 1, agentMode: 'receives' })).toEqual([
      'Mine, private',
      'Role note',
      'Everyone, global',
      'Stale',
      'In ai-hub',
    ]);
  });

  test('a project filter shows that project; with "receives" it also keeps global notes', () => {
    expect(run({ project: 5 })).toEqual(['In ai-hub']);
    expect(run({ project: 5, agentId: 1, agentMode: 'receives' })).toContain('Everyone, global');
    expect(run({ project: 5, agentId: 1 })).toEqual(['In ai-hub']);
    expect(run({ project: 'global' })).not.toContain('In ai-hub');
  });

  test('scope and trigger chips narrow, and the search covers title, Read when and owner', () => {
    expect(run({ scopes: ['all'] })).toEqual(['Everyone, global', 'In ai-hub']);
    expect(run({ triggers: ['RELEVANCE'] })).toEqual([]);
    expect(run({ query: 'backend' })).toEqual([
      'Role note',
      'Everyone, global',
      'Backend role',
      'Backend private',
    ]);
    expect(run({ query: 'flashes blank' })).toHaveLength(7);
  });
});

// Bug: the default order is not oldest-confirmed-first (the notes that need a look sink), or a note
// with no token count / no expiry sorts first instead of last. Tier: High (the default view and
// the sort contract of the table).
describe('sortNotes', () => {
  const fresh = aNote({
    id: 1,
    title: 'Fresh',
    confirmedDaysAgo: 2,
    headerTokens: 50,
    expiresAt: '2026-12-01T00:00:00.000Z',
  });
  const old = aNote({ id: 2, title: 'Old', confirmedDaysAgo: 120, headerTokens: null });
  const middle = aNote({
    id: 3,
    title: 'Middle',
    confirmedDaysAgo: 40,
    headerTokens: 10,
    expiresAt: '2026-11-20T00:00:00.000Z',
  });
  const sorted = (key: string, direction: 'asc' | 'desc'): Array<string> =>
    titles(sortNotes([fresh, old, middle], { key, direction }, ownerName, NOW));

  test('the default is oldest confirmation first', () => {
    expect(titles(sortNotes([fresh, old, middle], defaultSort, ownerName, NOW))).toEqual([
      'Old',
      'Middle',
      'Fresh',
    ]);
  });

  test('an unmeasured note stays last in either direction', () => {
    expect(sorted('tokens', 'desc')).toEqual(['Fresh', 'Middle', 'Old']);
    expect(sorted('tokens', 'asc')).toEqual(['Middle', 'Fresh', 'Old']);
  });

  test('Expires starts with the soonest, and a note that never expires stays last', () => {
    expect(sorted('expires', 'desc')).toEqual(['Middle', 'Fresh', 'Old']);
  });
});

// Bug: "Reaches N agents" counts or names the wrong agents (a role note reaching an agent without
// the role, the owner missing). Tier: Medium.
test('a note reaches its owner, then the agents of its roles or every agent', () => {
  expect(audienceOf(aNote({ agentId: 2 }), agents).map((agent) => agent.name)).toEqual([
    'Backend Engineer',
  ]);
  expect(
    audienceOf(aNote({ agentId: 2, share: 'role', roleIds: [10] }), agents).map(
      (agent) => agent.name,
    ),
  ).toEqual(['Backend Engineer', 'Front End Fixer', 'Frontend Engineer']);
  expect(audienceOf(aNote({ agentId: 1, share: 'all' }), agents)).toHaveLength(3);
});

// Bug: a link from the Budget tab ("see them") opens the list with other filters than it names, or
// a filter written to the address does not read back the same. Tier: Medium (the address is the
// contract between the two tabs).
test('filters round-trip through the address, and defaults leave it empty', () => {
  const filters = {
    ...noFilters,
    agentId: 3,
    agentMode: 'receives' as const,
    project: 'global' as const,
    status: 'look' as const,
    scopes: ['role' as const],
    triggers: ['ALWAYS' as const],
  };
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(paramsOfFilters(filters))) {
    if (value !== null) params.set(key, value);
  }
  expect(filtersFromParams(params)).toEqual(filters);
  expect(Object.values(paramsOfFilters(noFilters)).every((value) => value === null)).toBe(true);
  expect(filtersFromParams(new URLSearchParams('agent=abc&status=bogus&scope=x,none'))).toEqual({
    ...noFilters,
    scopes: ['none'],
  });
});
