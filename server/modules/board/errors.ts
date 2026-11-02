import type { BoardPlanView, TaskView } from '../../../shared/validation/Board';

/*
 * A refusal in the board module whose message is safe to show a user. `kind` is what the transport
 * maps to a status (transport/errors.ts): 'notFound' covers a row that does not exist and one that
 * belongs to someone else, 'invalid' a body that names something the user does not have or that the
 * card's state cannot take (400), and 'conflict' a stale version, a refused move or a dependency
 * cycle (409). A conflict carries `current`, the fresh row, for the client to swap in.
 */
export class BoardError extends Error {
  readonly kind: 'notFound' | 'invalid' | 'conflict';
  readonly current: TaskView | BoardPlanView | undefined;

  constructor(
    message: string,
    kind: 'notFound' | 'invalid' | 'conflict',
    current?: TaskView | BoardPlanView,
  ) {
    super(message);
    this.kind = kind;
    this.current = current;
  }
}
