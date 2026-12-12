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
  const byProject = activityByProject(
    new Map([
      running('asking', 'need', { state: 'waiting', askingOwner: true, active: true }),
      running('lead', 'idle', { agentsRunning: 1, active: true }),
      running('child', 'run', { state: 'running', active: true }),
      running('done', 'idle', {}),
    ]),
  );
  expect(byProject.get(1)).toMatchObject({ state: 'need', working: 3, attention: 1, sessions: 4 });

  const quiet = activityByProject(
    new Map([
      running('lead', 'idle', { agentsRunning: 1, active: true }),
      running('done', 'idle', {}),
    ]),
  );
  expect(quiet.get(1)).toMatchObject({ state: 'run', working: 1, attention: 0 });

  const finished = activityByProject(new Map([running('done', 'idle', {})]));
  expect(finished.get(1)).toMatchObject({ state: 'idle', working: 0, attention: 0 });
});
