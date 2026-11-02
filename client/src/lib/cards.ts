import type { TaskStatus, TaskView } from '@shared/validation/Board';

/* What the board and the Inbox both say about a card. */

/** A card blocked with the owner as the one who unblocks it: an approval waiting on him. */
export const isWaiting = (task: TaskView): boolean =>
  task.status === 'blocked' && task.blockedBy === 'patrick';

/** A link on a card that opens in the browser (https only), as opposed to a repo path with no viewer. */
export const isWebLink = (link: string): boolean => /^https:\/\//i.test(link);

/** Each status as the board, the Inbox and the Library name it. */
export const statusLabels: Readonly<Record<TaskStatus, string>> = {
  backlog: 'Backlog',
  queued: 'Queued',
  inProgress: 'In progress',
  needsReview: 'Needs review',
  inReview: 'In review',
  blocked: 'Blocked',
  parked: 'Parked',
  done: 'Done',
  cancelled: 'Cancelled',
};

/** Each status's colour, as the CSS value its dot, pill and heading draw with. */
export const statusColour: Readonly<Record<TaskStatus, string>> = {
  backlog: 'var(--color-st-backlog)',
  queued: 'var(--color-st-queued)',
  inProgress: 'var(--color-st-in-progress)',
  needsReview: 'var(--color-st-needs-review)',
  inReview: 'var(--color-st-in-review)',
  blocked: 'var(--color-st-blocked)',
  parked: 'var(--color-st-parked)',
  done: 'var(--color-st-done)',
  cancelled: 'var(--color-st-cancelled)',
};
