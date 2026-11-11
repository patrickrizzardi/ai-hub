import { buildTrees } from '@/features/org/running/sessionTrees';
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
  buildTrees(sessions)
    .filter((tree) => tree.projectId === projectId)
    .flatMap((tree) => tree.nodes.flatMap((node) => (node.parentId === null ? [node.session] : [])))
    .filter((session) => !session.retired)
    .sort((a, b) => (b.lastRunAt ?? b.createdAt).localeCompare(a.lastRunAt ?? a.createdAt))[0];
