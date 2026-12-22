import { needsOwner } from '@/features/org/running/runStates';
import type { RunningSession } from '@/features/org/running/useRunning';
import type { PauseAllState } from '@shared/validation/PauseAll';

/** How a project reads in the rail's filter: something wants you, something works, or neither. */
export type ProjectState = 'need' | 'run' | 'idle';

export interface ProjectActivity {
  readonly state: ProjectState;
  readonly working: number;
  readonly attention: number;
  /** Every session of the project the Running view holds, finished ones included. */
  readonly sessions: number;
  /** When the open run of the project's longest-working lead started; null when no lead is working. */
  readonly leadSince: string | null;
}

export const quietProject: ProjectActivity = {
  state: 'idle',
  working: 0,
  attention: 0,
  sessions: 0,
  leadSince: null,
};

/**
 * Each project's activity, by project id; a project with no session held reads `quietProject`. The
 * running count is the server's (`runningByProject` of the Pause all state, the same sessions the
 * global bar counts as running), the other figures come from the sessions the Running view holds.
 */
export const activityByProject = (
  sessions: ReadonlyMap<string, RunningSession>,
  runningByProject: PauseAllState['runningByProject'],
): ReadonlyMap<number, ProjectActivity> => {
  const workingIn = new Map(runningByProject.map((entry) => [entry.projectId, entry.running]));
  const byProject = new Map<number, Array<RunningSession>>();
  for (const session of sessions.values()) {
    if (session.projectId !== null) {
      byProject.set(session.projectId, [...(byProject.get(session.projectId) ?? []), session]);
    }
  }
  for (const projectId of workingIn.keys()) {
    if (!byProject.has(projectId)) {
      byProject.set(projectId, []);
    }
  }
  const out = new Map<number, ProjectActivity>();
  for (const [projectId, held] of byProject) {
    const working = workingIn.get(projectId) ?? 0;
    const attention = held.filter(needsOwner).length;
    const [leadSince = null] = held
      .filter((session) => session.lead && session.session.active)
      .flatMap((session) => (session.session.lastRunAt === null ? [] : [session.session.lastRunAt]))
      .sort();
    let state: ProjectState = 'idle';
    if (attention > 0) {
      state = 'need';
    } else if (working > 0) {
      state = 'run';
    }
    out.set(projectId, { state, working, attention, sessions: held.length, leadSince });
  }
  return out;
};
