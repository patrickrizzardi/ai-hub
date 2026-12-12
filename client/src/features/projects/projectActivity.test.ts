import { expect, test } from 'bun:test';

import type { RunningSession } from '@/features/org/running/useRunning';
import type { SessionView } from '@/features/sessions/api/types';

import { activityByProject, workingByProject } from './projectActivity';

const rowsOf = (entries: ReadonlyArray<readonly [string, RunningSession]>) =>
  entries.map(([, entry]) => entry.session);

const running = (id: string, state: RunningSession['state'], over: Partial<SessionView>) =>
  [
    id,
    {
      id,
      session: {
        id,
        projectId: 1,
        parentSessionId: null,
        observes: null,
        noProject: false,
        dispatched: false,
        handedTo: null,
        verifiesTaskId: null,
        state: 'idle',
        lastRunAt: null,
        agentsRunning: 0,
        active: false,
        ...over,
      } as SessionView,
      state,
      lead: false,
      projectId: 1,
    } as RunningSession,
  ] as const;

test('Medium: a project counts active sessions and those waiting on Chief; a finished one is idle', () => {
  const held = [
    running('asking', 'need', { state: 'waiting', askingOwner: true, active: true }),
    running('lead', 'idle', { agentsRunning: 1, active: true }),
    running('child', 'run', { state: 'running', active: true }),
    running('done', 'idle', {}),
  ];
  const byProject = activityByProject(new Map(held), rowsOf(held));
  expect(byProject.get(1)).toMatchObject({ state: 'need', working: 3, attention: 1, sessions: 4 });

  const quietHeld = [
    running('lead', 'idle', { agentsRunning: 1, active: true }),
    running('done', 'idle', {}),
  ];
  const quiet = activityByProject(new Map(quietHeld), rowsOf(quietHeld));
  expect(quiet.get(1)).toMatchObject({ state: 'run', working: 1, attention: 0 });

  const finishedHeld = [running('done', 'idle', {})];
  const finished = activityByProject(new Map(finishedHeld), rowsOf(finishedHeld));
  expect(finished.get(1)).toMatchObject({ state: 'idle', working: 0, attention: 0 });
});

// Bug: the rail counted only sessions whose own project is set, so a lead's sub-agents started with
// no project, and an observer of one of its chats, never showed in "N running". Tier: Medium.
test('Medium: running counts the lead, its sub-agents with no project and observers of its chats', () => {
  const held = [
    running('lead', 'idle', { agentsRunning: 2, active: true }),
    running('inProject', 'run', { parentSessionId: 'lead', state: 'running', active: true }),
    running('scratch', 'run', {
      projectId: null,
      noProject: true,
      parentSessionId: 'inProject',
      state: 'running',
      active: true,
    }),
    running('observer', 'run', {
      projectId: null,
      noProject: true,
      observes: 'lead',
      mode: 'observe',
      state: 'running',
      active: true,
    }),
    running('elsewhere', 'run', {
      projectId: null,
      noProject: true,
      state: 'running',
      active: true,
    }),
    running('finished', 'idle', { parentSessionId: 'lead' }),
  ];
  expect(workingByProject(rowsOf(held)).get(1)).toBe(4);
  expect(activityByProject(new Map(held), rowsOf(held)).get(1)).toMatchObject({ working: 4 });
});
