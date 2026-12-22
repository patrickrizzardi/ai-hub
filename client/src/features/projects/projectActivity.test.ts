import { expect, test } from 'bun:test';

import type { RunningSession } from '@/features/org/running/useRunning';
import type { SessionView } from '@/features/sessions/api/types';

import { activityByProject } from './projectActivity';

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

test('Medium: a project reads the server count of running sessions, and its attention from the sessions held', () => {
  const held = [
    running('asking', 'need', { state: 'waiting', askingOwner: true, active: true }),
    running('child', 'run', { state: 'running', active: true }),
    running('done', 'idle', {}),
  ];
  const byProject = activityByProject(new Map(held), [{ projectId: 1, running: 2 }]);
  expect(byProject.get(1)).toMatchObject({ state: 'need', working: 2, attention: 1, sessions: 3 });

  const quiet = activityByProject(new Map([running('done', 'idle', {})]), [
    { projectId: 1, running: 1 },
  ]);
  expect(quiet.get(1)).toMatchObject({ state: 'run', working: 1, attention: 0 });

  const finished = activityByProject(new Map([running('done', 'idle', {})]), []);
  expect(finished.get(1)).toMatchObject({ state: 'idle', working: 0, attention: 0 });
});

test('Medium: a project the server counts running in shows even when the Running view holds none of its sessions', () => {
  const byProject = activityByProject(new Map(), [{ projectId: 7, running: 3 }]);
  expect(byProject.get(7)).toMatchObject({ state: 'run', working: 3, sessions: 0 });
});
