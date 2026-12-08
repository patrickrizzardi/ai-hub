import type { SessionView } from '@/features/sessions/api/types';

import type { Lane } from './lanes';
import type { WorktreeRow } from './worktrees';

/*
 * The Editor's chat dock (ui-standards "Editor"): the main chat beside the code, and a peek tab for
 * each agent still at work in its worktree.
 */

/** The dock's width bounds in pixels; dragging its inner edge stays between them. */
export const DOCK_LIMITS = { min: 360, max: 900 } as const;

/** The dock's width before it is dragged: 600 on a wide screen (2560), 400 on a narrower one (1080). */
export const dockDefaultWidth = (wide: boolean): number => (wide ? 600 : 400);

/** The collapsed rail's width in pixels. */
export const DOCK_RAIL = 40;

export interface DockTab {
  /** The session the tab shows. */
  readonly sessionId: string;
  readonly kind: 'main' | 'agent';
  /** The agent's name: "Tessa", "Frontend Engineer". */
  readonly name: string;
  /** The worktree's lane, for an agent's tab; null for the main chat. */
  readonly lane: Lane | null;
  readonly row: WorktreeRow | null;
}

/**
 * The tabs: the main chat first (when the project has a lead), then one for every agent still at
 * work in its worktree whose session is known, in the strips' order. A finished agent has no tab;
 * its chat is in the Sessions page.
 */
export const dockTabs = ({
  main,
  rows,
  lanes,
  sessions,
  agentName,
}: {
  readonly main: SessionView | undefined;
  readonly rows: ReadonlyArray<WorktreeRow>;
  readonly lanes: ReadonlyMap<number, Lane>;
  readonly sessions: ReadonlyArray<SessionView>;
  readonly agentName: (session: SessionView) => string;
}): Array<DockTab> => {
  const tabs: Array<DockTab> = [];
  if (main !== undefined) {
    tabs.push({ sessionId: main.id, kind: 'main', name: agentName(main), lane: null, row: null });
  }
  for (const row of rows) {
    const session = sessions.find((candidate) => candidate.id === row.worktree.sessionId);
    if (!row.live || session === undefined || session.id === main?.id) {
      continue;
    }
    tabs.push({
      sessionId: session.id,
      kind: 'agent',
      name: agentName(session),
      lane: lanes.get(row.worktree.id) ?? null,
      row,
    });
  }
  return tabs;
};
