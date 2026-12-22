import type { SessionView } from '@/features/sessions/api/types';
import type { PauseAllState } from '@shared/validation/PauseAll';

export const pauseAllOf = (sessions: ReadonlyArray<SessionView>): PauseAllState => {
  const running = sessions.filter((session) => session.state !== 'idle');
  const byProject = new Map<number, number>();
  for (const { projectId } of running) {
    if (projectId !== null) byProject.set(projectId, (byProject.get(projectId) ?? 0) + 1);
  }
  const parents = new Set(sessions.map((session) => session.parentSessionId));
  return {
    allPaused: false,
    kind: null,
    pausedAt: null,
    toStop: 0,
    running: running.length,
    runningIds: running.map((session) => session.id),
    runningLeadIds: running
      .filter((session) => parents.has(session.id))
      .map((session) => session.id),
    runningByProject: [...byProject].map(([projectId, count]) => ({ projectId, running: count })),
    held: 0,
    sessions: [],
    pausedOwn: 0,
    ownPaused: [],
  };
};
