import type { TaskStatus } from '../../../shared/validation/Board';
import type Task from '../../database/models/Task';

/*
 * Who may make a move. The one place the answer is decided, so the hub tools of slice 2 and the
 * REST route ask the same function.
 *
 * The owner may make any move. An agent's moves (accept, the assignee's moves, a lead's, a grant's:
 * .claude/plans/board-contract.md, "Moves") are slice 2: the Actor type already carries an agent
 * with its session, and the branch below is where those rules go. Until they are written an agent
 * actor is refused loudly, so no caller can reach a move by passing one.
 */

export type MoveActor = { kind: 'owner' } | { kind: 'agent'; agentId: number; sessionId: string };

export const assertMoveAllowed = (actor: MoveActor, _task: Task, _to: TaskStatus): void => {
  if (actor.kind === 'owner') return;
  throw new Error('Agent move rules are not built yet (board slice 2)');
};
