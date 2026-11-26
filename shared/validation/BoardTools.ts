import type { HubToolName } from './Claude';
import type { BoardScope, TaskStatus } from './Board';

/*
 * The hub tools the task board's agent settings grant (Board.ts re-exports both exports for its
 * callers). Its own concern: which settings hold which tools, separate from the board's row shapes.
 */

// Why an agent holds a board tool: its boardScope, or its boardGrants rows.
export type BoardToolReason = 'scope' | 'grants';

const BOARD_READ_TOOLS = ['mcp__hub__read_board', 'mcp__hub__read_task'] as const;
const BOARD_MOVE_TOOL = 'mcp__hub__move_task';

/*
 * The hub tools an agent's board settings grant it, on top of its own tool list and its org lines
 * (server/modules/org/reach.ts grantedHubTools calls this, and a client previewing a draft calls it
 * too). Any grant gives read_board, read_task and move_task, since a status it may move cards out of
 * is no use unseen; boardScope 'all' gives read_board and read_task. With both, each tool is listed
 * once and the reads are held by 'scope': boardScope is the read setting, so its reason stands for
 * them, and move_task is held by 'grants'. Neither gives nothing. In hubTools order. A tool the
 * agent's own tool list already names is still listed here; whether to show it as the agent's own
 * is the caller's to decide.
 */
export const boardHeldTools = ({
  boardScope,
  grants,
}: {
  boardScope: BoardScope;
  grants: ReadonlyArray<TaskStatus>;
}): Array<{ tool: HubToolName; by: BoardToolReason }> => {
  const granted = grants.length > 0;
  const reads = (by: BoardToolReason): Array<{ tool: HubToolName; by: BoardToolReason }> =>
    BOARD_READ_TOOLS.map((tool) => ({ tool, by }));
  if (boardScope === 'all') {
    return [
      ...(granted ? [{ tool: BOARD_MOVE_TOOL, by: 'grants' } as const] : []),
      ...reads('scope'),
    ];
  }
  return granted ? [{ tool: BOARD_MOVE_TOOL, by: 'grants' }, ...reads('grants')] : [];
};
