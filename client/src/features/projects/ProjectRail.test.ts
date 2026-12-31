import { expect, test } from 'bun:test';

import type { Project } from '../library/api/types';
import { initialRail, railRows } from './ProjectRail';
import { stateText } from './ProjectRow';
import type { ProjectActivity } from './projectActivity';
import { quietProject } from './projectActivity';

const project = (id: number, name: string): Project => ({ id, name }) as Project;

const projects = [
  project(1, 'zeta'),
  project(2, 'alpha'),
  project(3, 'Mid'),
  project(4, 'beta'),
  project(5, 'omega'),
  project(6, 'gamma'),
];
const activity: Record<number, ProjectActivity> = {
  1: { ...quietProject, working: 1 },
  2: { ...quietProject, attention: 2 },
  3: { ...quietProject, working: 2, attention: 1 },
  4: { ...quietProject, attention: 1 },
  // 5 and 6 have none
};
const activityOf = (id: number): ProjectActivity => activity[id] ?? quietProject;
const names = (direction: 'asc' | 'desc'): Array<string> =>
  railRows(projects, activityOf, {
    ...initialRail,
    sort: { key: 'running', direction },
  }).map((row) => row.name);

// Bug: the rail opens by name, so a project with a session working or waiting on you sits among
// the idle ones; or its ties come out in the order the hub listed them. Tier: High (pure ordering).
test('the Running rail lists projects working, then needing you, then the rest, ties by name', () => {
  expect(railRows(projects, activityOf, initialRail).map((row) => row.name)).toEqual([
    'Mid',
    'zeta',
    'alpha',
    'beta',
    'gamma',
    'omega',
  ]);
});

test('the reversed Running rail reverses the tiers and keeps ties by name', () => {
  expect(names('asc')).toEqual(['gamma', 'omega', 'alpha', 'beta', 'Mid', 'zeta']);
});

// Bug: "N need you" replaced the running count, so a project with 6 working sessions showed only 1. Tier: Low.
test('a row that needs you also shows how many are running', () => {
  const ready = { id: 1, status: 'ready' } as Project;
  const both = { ...quietProject, state: 'need' as const, attention: 1, working: 3, sessions: 4 };
  expect(stateText(ready, both, false).text).toBe('1 need you · 3 running');
  expect(stateText(ready, { ...both, working: 0 }, false).text).toBe('1 need you');
});
