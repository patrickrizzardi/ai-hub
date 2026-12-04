import type { ItemAgent } from '@shared/validation/ItemAgents';
import { describe, expect, test } from 'bun:test';

import { reachDiff, reachGroups, scopeChanged } from './scope';
import type { Scope } from './scope';

const engineer = { id: 1, name: 'engineer', description: '' };
const reviewer = { id: 2, name: 'reviewer', description: '' };

const agent = (
  id: number,
  name: string,
  how: { byHand?: boolean; viaRoles?: Array<typeof engineer> } = {},
): ItemAgent => ({ id, name, byHand: how.byHand ?? false, viaRoles: how.viaRoles ?? [] });

/*
 * Bug: a scope move that drops agents hides behind a total ("7 agents"), or an agent that moves
 * from one role to another is shown as both lost and gained. Tier: High (a pure diff that decides
 * what the owner is told a rule or runbook change does to who gets it).
 */
describe('reachDiff', () => {
  const doe = agent(1, 'Director of Engineering');
  const fixer = agent(2, 'Library Fixer');
  const scout = agent(3, 'Scout');

  test.each([
    ['gains, loses and keeps by agent', [doe, fixer], [doe, scout], [scout], [fixer], [doe]],
    ['nobody before: everyone gains', [], [doe, fixer], [doe, fixer], [], []],
    ['nobody after: everyone loses', [doe, fixer], [], [], [doe, fixer], []],
    ['no change keeps everyone', [doe], [doe], [], [], [doe]],
    ['both empty is empty', [], [], [], [], []],
  ])('%s', (_name, before, after, gains, loses, keeps) => {
    expect(reachDiff(before, after)).toEqual({ gains, loses, keeps });
  });

  test('the same agent reached another way is kept, not lost and gained', () => {
    const viaEngineer = agent(1, 'Director of Engineering', { viaRoles: [engineer] });
    const viaReviewer = agent(1, 'Director of Engineering', { viaRoles: [reviewer] });
    expect(reachDiff([viaEngineer], [viaReviewer])).toEqual({
      gains: [],
      loses: [],
      keeps: [viaReviewer],
    });
  });
});

describe('reachGroups', () => {
  test('groups agents under the role that brings them, then by hand, then the project', () => {
    const groups = reachGroups([
      agent(1, 'Frontend Engineer', { viaRoles: [engineer] }),
      agent(2, 'UI/UX Designer', { viaRoles: [reviewer] }),
      agent(3, 'Scout', { byHand: true }),
      agent(4, 'Library Fixer', { viaRoles: [engineer, reviewer] }),
      agent(5, 'In project'),
    ]);
    expect(groups).toEqual([
      { via: 'via engineer', names: ['Frontend Engineer', 'Library Fixer'] },
      { via: 'via reviewer', names: ['UI/UX Designer'] },
      { via: 'by hand', names: ['Scout'] },
      { via: 'via its project', names: ['In project'] },
    ]);
  });

  test('nobody reached has no group', () => {
    expect(reachGroups([])).toEqual([]);
  });
});

describe('scopeChanged', () => {
  const global: Scope = { projectId: null, trigger: { by: 'ALWAYS' }, roleIds: [1, 2] };

  test('marks only the facts that differ', () => {
    expect(scopeChanged(global, { ...global, projectId: 3, roleIds: [] })).toEqual({
      applies: true,
      trigger: false,
      roles: true,
    });
  });

  test('role order and an identical trigger are no change', () => {
    expect(scopeChanged(global, { ...global, roleIds: [2, 1] })).toEqual({
      applies: false,
      trigger: false,
      roles: false,
    });
  });

  test.each<[string, Scope['trigger']]>([
    ['another kind', { by: 'RELEVANCE' }],
    ['a glob trigger', { by: 'GLOB', globs: ['server/**'] }],
  ])('%s is a trigger change', (_name, trigger) => {
    expect(scopeChanged(global, { ...global, trigger }).trigger).toBe(true);
  });

  test('globs that differ, or are reordered, are a trigger change; the same are not', () => {
    const glob = (globs: Array<string>): Scope => ({ ...global, trigger: { by: 'GLOB', globs } });
    expect(scopeChanged(glob(['a', 'b']), glob(['a', 'c'])).trigger).toBe(true);
    expect(scopeChanged(glob(['a', 'b']), glob(['a', 'b'])).trigger).toBe(false);
  });

  test('a runbook has no trigger on either side', () => {
    const runbook: Scope = { projectId: null, trigger: null, roleIds: [] };
    expect(scopeChanged(runbook, runbook).trigger).toBe(false);
  });
});
