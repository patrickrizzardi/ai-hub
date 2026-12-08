import { assignLanes as assignSharedLanes } from '@shared/utils/lanes';
import type { Lane } from '@shared/utils/lanes';

import type { WorktreeRow } from './worktrees';

/*
 * A worktree's lane in the Editor's mixing desk (ui-standards "Editor"): a two-letter monogram and
 * a lane colour. The rules live in shared/utils/lanes.ts, which the hub also uses to name the lanes
 * in VS Code's presence badges, so the two always agree; this adapts the picker's rows to it.
 */

export { AGENT_LANE_TONES, monogramCandidates } from '@shared/utils/lanes';
export type { Lane, LaneTone } from '@shared/utils/lanes';

/** The lane of every worktree row, by worktree id (shared/utils/lanes.ts assignLanes). */
export const assignLanes = (rows: ReadonlyArray<WorktreeRow>): ReadonlyMap<number, Lane> =>
  assignSharedLanes(rows.map((row) => ({ id: row.worktree.id, mine: row.mine, who: row.who })));
