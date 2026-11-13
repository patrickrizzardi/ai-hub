import { projectLeads } from '@/features/org/running/sessionTrees';
import type { SessionView } from '@/features/sessions/api/types';

/**
 * A project's lead the owner talks to: the newest lead among its sessions (the one that crossed
 * into the project, or that the owner started in it), by when it last ran. A session set aside is
 * not one; undefined when the project has none.
 */
export const newestLead = (
  sessions: ReadonlyArray<SessionView>,
  projectId: number,
): SessionView | undefined =>
  projectLeads(sessions, projectId)
    .filter((session) => !session.retired)
    .sort((left, right) =>
      (right.lastRunAt ?? right.createdAt).localeCompare(left.lastRunAt ?? left.createdAt),
    )[0];
