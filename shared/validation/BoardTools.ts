import type { HubToolName } from './Claude';
import type { BoardScope, TaskStatus } from './Board';

/*
 * The hub tools the task board's agent settings grant (Board.ts re-exports both exports for its
 * callers). Its own concern: which settings hold which tools, separate from the board's row shapes.
 */

// Why an agent holds a board tool: its boardScope, its boardGrants rows, or its boardAdmin switch.
export type BoardToolReason = 'scope' | 'grants' | 'admin';

const BOARD_READ_TOOLS = ['mcp__hub__read_board', 'mcp__hub__read_task'] as const;
const BOARD_MOVE_TOOL = 'mcp__hub__move_task';
const BOARD_EDIT_TOOL = 'mcp__hub__update_task';

/*
 * The hub tools an agent's board settings grant it, on top of its own tool list and its org lines
 * (server/modules/org/reach.ts grantedHubTools calls this, and a client previewing a draft calls it
 * too). Any grant gives read_board, read_task and move_task, since a status it may move cards out of
 * is no use unseen; boardScope 'all' gives read_board and read_task; boardAdmin (left out is off)
 * gives read_board, read_task and update_task, since assigning and editing any card needs the tool
 * and the sight of the cards, and no move_task: board admin is not a grant. Each tool is listed once,
 * in hubTools order. The reads are held by 'scope' when boardScope is 'all' (it is the read setting,
 * so its reason stands for them), else by 'admin' when boardAdmin is on, else by 'grants';
 * move_task is held by 'grants' and update_task by 'admin'. Nothing set gives nothing. A tool the
 * agent's own tool list already names is still listed here; whether to show it as the agent's own
 * is the caller's to decide.
 */
export const boardHeldTools = ({
  boardScope,
  grants,
  boardAdmin = false,
}: {
  boardScope: BoardScope;
  grants: ReadonlyArray<TaskStatus>;
  boardAdmin?: boolean;
}): Array<{ tool: HubToolName; by: BoardToolReason }> => {
  const readsHeldBy = ((): BoardToolReason | null => {
    if (boardScope === 'all') return 'scope';
    if (boardAdmin) return 'admin';
    return grants.length > 0 ? 'grants' : null;
  })();
  return [
    ...(grants.length > 0 ? [{ tool: BOARD_MOVE_TOOL, by: 'grants' } as const] : []),
    ...(readsHeldBy === null ? [] : BOARD_READ_TOOLS.map((tool) => ({ tool, by: readsHeldBy }))),
    ...(boardAdmin ? [{ tool: BOARD_EDIT_TOOL, by: 'admin' } as const] : []),
  ];
};
