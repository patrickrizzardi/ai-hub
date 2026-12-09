import { needsOwner } from '@/features/org/running/runStates';
import type { RunningSession } from '@/features/org/running/useRunning';

/** How a project reads in the rail's filter: something wants you, something works, or neither. */
export type ProjectState = 'need' | 'run' | 'idle';

/**
 * What a project's sessions are doing, counted over the sessions the Running view holds (every
 * tree with an active session, or one that ran in the last half hour; useRunning.ts).
 */
export interface ProjectActivity {
  readonly state: ProjectState;
  /** Sessions the hub reports `active`: a run open, an agent below them running, or Chief awaited. */
  readonly working: number;
  /** Sessions waiting on Chief (`ownerWait`), plus your own failed or stalled ones (`needsOwner`). */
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

/** Each project's activity, by project id; a project with no session held reads `quietProject`. */
export const activityByProject = (
  sessions: ReadonlyMap<string, RunningSession>,
): ReadonlyMap<number, ProjectActivity> => {
  const byProject = new Map<number, Array<RunningSession>>();
  for (const session of sessions.values()) {
    if (session.projectId !== null) {
      byProject.set(session.projectId, [...(byProject.get(session.projectId) ?? []), session]);
    }
  }
  const out = new Map<number, ProjectActivity>();
  for (const [projectId, held] of byProject) {
    const working = held.filter((session) => session.session.active).length;
    const attention = held.filter(
      (session) => session.session.ownerWait !== null || needsOwner(session),
    ).length;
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
