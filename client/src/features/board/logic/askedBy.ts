import type { TaskView } from '@shared/validation/Board';

/**
 * Who a card waiting on the owner is asked by: the one that blocked it, else the agent the card is
 * assigned to, else a plain "An agent". The blocker is not always the assignee, so the name says
 * who is actually waiting for the answer.
 */
export const askedByName = (task: TaskView): string =>
  task.blockedByActor?.name ?? task.assignedAgent?.name ?? 'An agent';
