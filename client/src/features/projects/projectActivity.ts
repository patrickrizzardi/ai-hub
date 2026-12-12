import { needsOwner } from '@/features/org/running/runStates';
import type { RunningSession } from '@/features/org/running/useRunning';
import type { SessionView } from '@/features/sessions/api/types';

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
 * The project a session counts toward: its own, else its nearest ancestor's, going up through the
 * session that dispatched it, or for an observer the session it watches. Null when none up the chain
 * has one, or when the chain leaves the loaded rows.
 */
const projectOfTree = (
  session: SessionView,
  byId: ReadonlyMap<string, SessionView>,
): number | null => {
  const seen = new Set<string>();
  let current: SessionView | undefined = session;
  while (current !== undefined && !seen.has(current.id)) {
    if (current.projectId !== null) {
      return current.projectId;
    }
    seen.add(current.id);
    const above: string | null = current.parentSessionId ?? current.observes;
    current = above === null ? undefined : byId.get(above);
  }
  return null;
};

/** How many sessions are running in each project's tree, the project's lead and sub-agents included. */
export const workingByProject = (rows: ReadonlyArray<SessionView>): ReadonlyMap<number, number> => {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const counts = new Map<number, number>();
  for (const row of rows) {
    const projectId = row.active ? projectOfTree(row, byId) : null;
    if (projectId !== null) {
      counts.set(projectId, (counts.get(projectId) ?? 0) + 1);
    }
  }
  return counts;
};

/**
 * Each project's activity, by project id; a project with no session held reads `quietProject`. The
 * running count is every working session in the project's tree (`workingByProject`), the other
 * figures come from the sessions the Running view holds.
 */
export const activityByProject = (
  sessions: ReadonlyMap<string, RunningSession>,
  rows: ReadonlyArray<SessionView>,
): ReadonlyMap<number, ProjectActivity> => {
  const workingIn = workingByProject(rows);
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
